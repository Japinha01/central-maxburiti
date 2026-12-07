#!/usr/bin/env python3
"""VPS Bot: roda comandos na VPS pelo Telegram, com progresso ao vivo.

Sem dependencias (so a biblioteca padrao do Python 3.10+).
Configuracao: /etc/vpsbot/vpsbot.env (token e ID) e /etc/vpsbot/projetos.json (projetos).

Comandos:
  /p [projeto]   escolhe o projeto (sem nome mostra botoes)
  /deploy /status /logs /reset   rodam o comando do projeto escolhido
  /sh <comando>  roda um comando livre na pasta do projeto (pede confirmacao)
  /jobs          lista o que esta rodando
  /cancelar [n]  para um comando em execucao
  /recarregar    rele o projetos.json
  /ajuda
"""
import html
import json
import os
import re
import signal
import subprocess
import threading
import time
import urllib.error
import urllib.request
import uuid

TOKEN = os.environ.get("TELEGRAM_TOKEN", "")
ALLOWED = {int(x) for x in re.split(r"[,\s]+", os.environ.get("TELEGRAM_ALLOWED_IDS", "")) if x.strip()}
PROJECTS_FILE = os.environ.get("VPSBOT_PROJECTS", "/etc/vpsbot/projetos.json")
STATE_FILE = os.environ.get("VPSBOT_STATE", "/var/lib/vpsbot/estado.json")
API = os.environ.get("TELEGRAM_API", "https://api.telegram.org")
EDIT_EVERY = float(os.environ.get("VPSBOT_EDIT_EVERY", "3"))
DEFAULT_TIMEOUT = int(os.environ.get("VPSBOT_TIMEOUT", "1800"))

# Comandos padrao de cada projeto (o projetos.json pode trocar qualquer um)
DEFAULT_CMDS = {
    "status": "docker compose ps",
    "logs": "docker compose logs --tail=80 --no-color",
    "deploy": "git pull --ff-only && docker compose up -d --build && docker compose ps",
    "reset": "docker compose restart && docker compose ps",
}
CONFIRM_DEFAULT = {"deploy", "reset"}

projects = {}
state = {"projeto": {}}  # chat_id -> projeto escolhido
pending = {}  # token curto -> dict(chat, projeto, cmd, nome)
jobs = {}  # numero -> Job
job_seq = [0]
lock = threading.Lock()


# ---------------------------------------------------------------- Telegram

def tg(method, http_timeout=40, **params):
    data = json.dumps(params).encode()
    req = urllib.request.Request(f"{API}/bot{TOKEN}/{method}", data=data,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=http_timeout) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        if "message is not modified" not in body:
            log(f"telegram {method} {e.code}: {body[:300]}")
        return {"ok": False, "description": body}
    except Exception as e:  # rede caiu, timeout etc.
        log(f"telegram {method} erro: {e}")
        return {"ok": False, "description": str(e)}


def send(chat, text, buttons=None, silent=False):
    p = {"chat_id": chat, "text": text, "parse_mode": "HTML",
         "disable_web_page_preview": True, "disable_notification": silent}
    if buttons:
        p["reply_markup"] = {"inline_keyboard": buttons}
    r = tg("sendMessage", **p)
    return r.get("result", {}).get("message_id") if r.get("ok") else None


def edit(chat, msg_id, text, buttons=None):
    p = {"chat_id": chat, "message_id": msg_id, "text": text, "parse_mode": "HTML",
         "disable_web_page_preview": True}
    p["reply_markup"] = {"inline_keyboard": buttons or []}
    tg("editMessageText", **p)


def log(msg):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), msg, flush=True)


def esc(s):
    return html.escape(s, quote=False)


# ---------------------------------------------------------------- Configuracao

def load_projects():
    global projects
    with open(PROJECTS_FILE, encoding="utf-8") as f:
        raw = json.load(f)
    out = {}
    for name, p in raw.items():
        if name.startswith("_"):
            continue
        cmds = dict(DEFAULT_CMDS)
        cmds.update(p.get("comandos", {}))
        out[name.lower()] = {
            "pasta": p["pasta"],
            "comandos": cmds,
            "confirmar": set(p.get("confirmar", CONFIRM_DEFAULT)),
            "timeout": int(p.get("timeout", DEFAULT_TIMEOUT)),
        }
    projects = out
    return out


def load_state():
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            state.update(json.load(f))
    except Exception:
        pass


def save_state():
    try:
        os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
        with open(STATE_FILE, "w", encoding="utf-8") as f:
            json.dump(state, f)
    except Exception as e:
        log(f"nao salvei estado: {e}")


def current(chat):
    name = state["projeto"].get(str(chat))
    return name if name in projects else None


# ---------------------------------------------------------------- Progresso

ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
# Marcadores que viram barra de verdade:
#   "##PASSO 2/5 Build"  (coloque echo assim nos seus scripts)
#   "[3/7]" dos passos do docker build, "Step 3/7" do docker antigo, "45%"
RE_PASSO = re.compile(r"##PASSO\s+(\d+)\s*/\s*(\d+)\s*(.*)")
RE_FRAC = re.compile(r"(?:\[|Step\s)(\d+)\s*/\s*(\d+)\]?")
RE_PCT = re.compile(r"(\d{1,3}(?:\.\d+)?)%")
SPIN = "◐◓◑◒"


def bar(frac, width=14):
    frac = max(0.0, min(1.0, frac))
    full = int(round(frac * width))
    return "▓" * full + "░" * (width - full) + f" {int(frac * 100)}%"


def fmt_dur(sec):
    sec = int(sec)
    return f"{sec // 60}min {sec % 60:02d}s" if sec >= 60 else f"{sec}s"


class Job(threading.Thread):
    def __init__(self, chat, projeto, nome, cmd):
        super().__init__(daemon=True)
        with lock:
            job_seq[0] += 1
            self.num = job_seq[0]
        self.chat, self.projeto, self.nome, self.cmd = chat, projeto, nome, cmd
        self.lines = []
        self.frac = None
        self.passo = ""
        self.proc = None
        self.cancelado = False
        self.inicio = time.time()

    def feed(self, line):
        line = ANSI.sub("", line).rstrip()
        # docker/progressos usam \r: fica so o ultimo pedaco
        if "\r" in line:
            line = line.split("\r")[-1]
        if not line:
            return
        m = RE_PASSO.search(line)
        if m:
            a, b = int(m.group(1)), int(m.group(2))
            if b:
                self.frac, self.passo = (a - 1) / b, m.group(3).strip()
            return  # marcador nao aparece no log
        m = RE_FRAC.search(line)
        if m and int(m.group(2)) > 0 and int(m.group(1)) <= int(m.group(2)):
            self.frac = int(m.group(1)) / int(m.group(2))
        else:
            m = RE_PCT.search(line)
            if m and float(m.group(1)) <= 100:
                self.frac = float(m.group(1)) / 100
        self.lines.append(line)
        if len(self.lines) > 400:
            del self.lines[:200]

    def tail(self, n, maxlen):
        t = "\n".join(self.lines[-n:])
        return t[-maxlen:] if len(t) > maxlen else t

    def header(self):
        return f"<b>#{self.num} · {esc(self.projeto)} · {esc(self.nome)}</b>\n<code>{esc(self.cmd[:200])}</code>"

    def progress_text(self, tick):
        dur = time.time() - self.inicio
        if self.frac is not None:
            linha = bar(self.frac)
        else:
            pos = tick % 10
            linha = "░" * pos + "▓▓▓" + "░" * (10 - pos) + "  rodando"
        passo = f"\n{esc(self.passo)}" if self.passo else ""
        t = self.tail(12, 1500)
        saida = f"\n<pre>{esc(t)}</pre>" if t else ""
        return f"{SPIN[tick % 4]} {self.header()}\n{linha} · {fmt_dur(dur)}{passo}{saida}"

    def run(self):
        p = projects[self.projeto]
        msg = send(self.chat, f"⏳ {self.header()}\ncomeçando…", silent=True)
        env = dict(os.environ, TERM="dumb", NO_COLOR="1", BUILDKIT_PROGRESS="plain",
                   COMPOSE_PROGRESS="plain", DEBIAN_FRONTEND="noninteractive")
        for k in ("TELEGRAM_TOKEN",):
            env.pop(k, None)
        try:
            self.proc = subprocess.Popen(
                ["bash", "-lc", self.cmd], cwd=p["pasta"], env=env,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                start_new_session=True)
        except Exception as e:
            send(self.chat, f"❌ {self.header()}\nNão consegui iniciar: {esc(str(e))}")
            jobs.pop(self.num, None)
            return

        reader = threading.Thread(target=self._read, daemon=True)
        reader.start()
        tick, last = 0, 0.0
        stop_btn = [[{"text": "⛔ Cancelar", "callback_data": f"x:{self.num}"}]]
        while self.proc.poll() is None:
            if time.time() - self.inicio > p["timeout"]:
                self.kill()
                self.lines.append(f"[tempo limite de {fmt_dur(p['timeout'])} atingido]")
            if msg and time.time() - last >= EDIT_EVERY:
                edit(self.chat, msg, self.progress_text(tick), stop_btn)
                tick, last = tick + 1, time.time()
            time.sleep(0.5)
        reader.join(timeout=5)
        code = self.proc.returncode
        dur = fmt_dur(time.time() - self.inicio)
        if self.cancelado:
            icon, status = "⛔", "cancelado"
        elif code == 0:
            icon, status = "✅", "terminou"
        else:
            icon, status = "❌", f"falhou (código {code})"
        t = self.tail(25, 3000)
        final = f"{icon} {self.header()}\n<b>{status}</b> em {dur}" + (f"\n<pre>{esc(t)}</pre>" if t else "")
        if msg:
            edit(self.chat, msg, final)
        # mensagem nova = notificacao no celular
        send(self.chat, f"{icon} <b>{esc(self.projeto)} · {esc(self.nome)}</b> {status} em {dur}")
        jobs.pop(self.num, None)

    def _read(self):
        for raw in iter(self.proc.stdout.readline, b""):
            self.feed(raw.decode("utf-8", errors="replace"))

    def kill(self):
        self.cancelado = True
        try:
            os.killpg(self.proc.pid, signal.SIGTERM)
            time.sleep(3)
            if self.proc.poll() is None:
                os.killpg(self.proc.pid, signal.SIGKILL)
        except Exception:
            pass


def start_job(chat, projeto, nome, cmd):
    j = Job(chat, projeto, nome, cmd)
    jobs[j.num] = j
    j.start()


# ---------------------------------------------------------------- Comandos

AJUDA = (
    "<b>VPS Bot</b>\n"
    "/p — escolher projeto (ou /p nome)\n"
    "/status · /logs · /deploy · /reset — no projeto escolhido\n"
    "/sh comando — roda na pasta do projeto (pede confirmação)\n"
    "/jobs — o que está rodando · /cancelar — para\n"
    "/recarregar — relê a lista de projetos\n\n"
    "Atalho: /deploy maxburiti roda direto naquele projeto."
)


def ask_confirm(chat, projeto, nome, cmd):
    tok = uuid.uuid4().hex[:10]
    pending[tok] = {"chat": chat, "projeto": projeto, "nome": nome, "cmd": cmd, "t": time.time()}
    send(chat, f"⚠️ Rodar em <b>{esc(projeto)}</b>?\n<code>{esc(cmd[:1000])}</code>",
         [[{"text": "✅ Rodar", "callback_data": f"ok:{tok}"},
           {"text": "Cancelar", "callback_data": f"no:{tok}"}]])


def project_buttons(prefix="p"):
    names = sorted(projects)
    rows = [names[i:i + 3] for i in range(0, len(names), 3)]
    return [[{"text": n, "callback_data": f"{prefix}:{n}"} for n in row] for row in rows]


def choose(chat, name):
    state["projeto"][str(chat)] = name
    save_state()
    p = projects[name]
    send(chat, f"📁 Projeto: <b>{esc(name)}</b>\n<code>{esc(p['pasta'])}</code>\n"
               f"/status · /logs · /deploy · /reset · /sh")


def handle_text(chat, text):
    text = text.strip()
    if not text.startswith("/"):
        return
    head, _, arg = text.partition(" ")
    cmd = head[1:].split("@")[0].lower()
    arg = arg.strip()

    if cmd in ("start", "ajuda", "help"):
        send(chat, AJUDA)
    elif cmd == "p":
        if not arg:
            cur = current(chat)
            send(chat, f"Projeto atual: <b>{esc(cur or 'nenhum')}</b>. Escolha:", project_buttons())
        elif arg.lower() in projects:
            choose(chat, arg.lower())
        else:
            send(chat, f"Não conheço <b>{esc(arg)}</b>. Escolha:", project_buttons())
    elif cmd in ("recarregar", "reload"):
        try:
            load_projects()
            send(chat, f"Projetos: {', '.join(sorted(projects)) or 'nenhum'}")
        except Exception as e:
            send(chat, f"❌ Erro no projetos.json: {esc(str(e))}")
    elif cmd == "jobs":
        if not jobs:
            send(chat, "Nada rodando.")
        else:
            send(chat, "\n".join(f"#{j.num} {esc(j.projeto)} · {esc(j.nome)} · {fmt_dur(time.time() - j.inicio)}"
                                 for j in jobs.values()))
    elif cmd in ("cancelar", "cancel"):
        alvo = [jobs[int(arg)]] if arg.isdigit() and int(arg) in jobs else list(jobs.values())[-1:]
        if not alvo:
            send(chat, "Nada rodando.")
        for j in alvo:
            threading.Thread(target=j.kill, daemon=True).start()
    elif cmd == "sh":
        proj = current(chat)
        if not proj:
            send(chat, "Escolha o projeto antes:", project_buttons())
        elif not arg:
            send(chat, "Use: /sh comando")
        else:
            ask_confirm(chat, proj, "sh", arg)
    else:
        # /deploy, /status... (ou qualquer comando definido no projetos.json)
        proj = current(chat)
        if arg and arg.lower() in projects:
            proj = arg.lower()
        if proj and cmd in projects[proj]["comandos"]:
            line = projects[proj]["comandos"][cmd]
            if cmd in projects[proj]["confirmar"]:
                ask_confirm(chat, proj, cmd, line)
            else:
                start_job(chat, proj, cmd, line)
        elif not proj and any(cmd in p["comandos"] for p in projects.values()):
            send(chat, "Escolha o projeto antes:", project_buttons())
        else:
            send(chat, f"Comando desconhecido. /ajuda")


def handle_callback(cb):
    chat = cb["message"]["chat"]["id"]
    msg_id = cb["message"]["message_id"]
    data = cb.get("data", "")
    tg("answerCallbackQuery", callback_query_id=cb["id"])
    kind, _, val = data.partition(":")
    if kind == "p" and val in projects:
        edit(chat, msg_id, f"📁 <b>{esc(val)}</b>")
        choose(chat, val)
    elif kind in ("ok", "no"):
        job = pending.pop(val, None)
        if not job or job["chat"] != chat or time.time() - job["t"] > 600:
            edit(chat, msg_id, "Expirou. Mande o comando de novo.")
        elif kind == "no":
            edit(chat, msg_id, f"Cancelado: <code>{esc(job['cmd'][:300])}</code>")
        else:
            edit(chat, msg_id, f"▶️ <code>{esc(job['cmd'][:300])}</code>")
            start_job(chat, job["projeto"], job["nome"], job["cmd"])
    elif kind == "x" and val.isdigit() and int(val) in jobs:
        threading.Thread(target=jobs[int(val)].kill, daemon=True).start()


def allowed(update):
    src = update.get("message") or update.get("edited_message") or update.get("callback_query") or {}
    user = (src.get("from") or {}).get("id")
    chat = ((src.get("chat") or (src.get("message") or {}).get("chat")) or {}).get("id")
    # so conversa privada com o dono: usuario e chat precisam ser o ID liberado
    return user in ALLOWED and chat in ALLOWED


def main():
    if not TOKEN or not ALLOWED:
        raise SystemExit("Defina TELEGRAM_TOKEN e TELEGRAM_ALLOWED_IDS no vpsbot.env")
    load_projects()
    load_state()
    tg("setMyCommands", commands=[
        {"command": "p", "description": "Escolher projeto"},
        {"command": "status", "description": "Status do projeto"},
        {"command": "logs", "description": "Últimos logs"},
        {"command": "deploy", "description": "Atualizar e subir"},
        {"command": "reset", "description": "Reiniciar"},
        {"command": "sh", "description": "Comando livre na pasta do projeto"},
        {"command": "jobs", "description": "O que está rodando"},
        {"command": "cancelar", "description": "Parar comando"},
        {"command": "ajuda", "description": "Ajuda"},
    ])
    log(f"VPS Bot no ar. Projetos: {', '.join(sorted(projects))}")
    offset = None
    while True:
        params = {"timeout": 30, "allowed_updates": ["message", "callback_query"]}
        if offset is not None:
            params["offset"] = offset
        r = tg("getUpdates", http_timeout=45, **params)
        if not r.get("ok"):
            time.sleep(5)
            continue
        for up in r["result"]:
            offset = up["update_id"] + 1
            if not allowed(up):
                src = up.get("message") or up.get("callback_query") or {}
                log(f"ignorado: mensagem de {(src.get('from') or {}).get('id')}")
                continue
            try:
                if "callback_query" in up:
                    handle_callback(up["callback_query"])
                elif "message" in up and "text" in up["message"]:
                    handle_text(up["message"]["chat"]["id"], up["message"]["text"])
            except Exception as e:
                log(f"erro tratando update: {e!r}")


if __name__ == "__main__":
    main()
