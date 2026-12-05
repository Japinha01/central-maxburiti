import { randomBytes } from 'node:crypto';
import { condominio, marca } from '../perfil.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { one, query } from '../db.js';
import { emailEnabled, sendEmail } from '../crm/email.js';
import { hashPassword, sameOrigin, startSession, tokenHash, validarSenha } from './auth.js';
import { back, pgErr, render, requireAdmin } from './common.js';
import { authPage, brandHtml, esc, flash, icon } from './ui.js';

/** Convites por e-mail: o admin convida, a pessoa abre o link, escolhe usuário e senha e já entra. */

const DIAS = 7;
const ABA = '/painel/configuracoes?aba=usuarios';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Convite {
  id: number;
  email: string;
  nome: string;
  papel: 'admin' | 'atendente';
  expira_em: Date;
  usado_em: Date | null;
}

export interface ConviteOpts {
  emailFetch?: typeof fetch;
}

const linkDe = (token: string) => `${config.PUBLIC_URL.replace(/\/+$/, '')}/convite/${token}`;

function emailConvite(c: { nome: string; papel: string }, quem: string, link: string) {
  const primeiro = c.nome.split(' ')[0];
  const papel = c.papel === 'admin' ? 'administrador' : 'atendente';
  const text = `Olá, ${primeiro}!\n\n${quem} convidou você para entrar na ${marca.app} como ${papel}.\n\nCrie seu acesso por este link (vale ${DIAS} dias):\n${link}\n\nSe você não esperava este convite, ignore este e-mail.`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f3f8;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1d1b29">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border-radius:16px;padding:32px">
<tr><td><div style="display:inline-block;background:${condominio ? '#1d7a3e' : '#6d4cff'};color:#fff;font-weight:800;border-radius:10px;padding:8px 10px">${marca.sigla}</div>
<h1 style="font-size:20px;margin:20px 0 8px">Olá, ${esc(primeiro)}!</h1>
<p style="font-size:15px;line-height:1.5;margin:0 0 20px">${esc(quem)} convidou você para entrar na <b>${esc(marca.app)}</b> como <b>${papel}</b>.</p>
<a href="${esc(link)}" style="display:inline-block;background:#6d4cff;color:#fff;text-decoration:none;font-weight:700;border-radius:10px;padding:12px 20px">Criar meu acesso</a>
<p style="font-size:13px;color:#6b6880;line-height:1.5;margin:20px 0 0">O link vale ${DIAS} dias. Se o botão não abrir, copie e cole no navegador:<br><span style="word-break:break-all">${esc(link)}</span></p>
<p style="font-size:13px;color:#6b6880;margin:16px 0 0">Se você não esperava este convite, ignore este e-mail.</p>
</td></tr></table></td></tr></table></body></html>`;
  return { subject: `${quem} convidou você para a ${marca.app}`, html, text };
}

/** Gera um token novo para o convite e tenta mandar o e-mail. */
async function emitir(c: Convite, quem: string, opts: ConviteOpts) {
  const token = randomBytes(24).toString('base64url');
  await query(`UPDATE convites SET token_hash = $2, expira_em = now() + interval '${DIAS} days', enviado_em = NULL, erro_envio = NULL WHERE id = $1`, [c.id, tokenHash(token)]);
  const link = linkDe(token);
  let erro: string | null = null;
  if (emailEnabled()) {
    try {
      await sendEmail({ to: c.email, ...emailConvite(c, quem, link) }, opts.emailFetch);
      await query('UPDATE convites SET enviado_em = now() WHERE id = $1', [c.id]);
    } catch (err) {
      erro = (err as Error).message;
      await query('UPDATE convites SET erro_envio = $2 WHERE id = $1', [c.id, erro]);
    }
  }
  return { link, enviado: emailEnabled() && !erro, erro };
}

function telaLink(req: FastifyRequest, reply: FastifyReply, c: Convite, r: { link: string; enviado: boolean; erro: string | null }) {
  const status = r.enviado
    ? `<div class="flash ok">${icon('check')}E-mail enviado para <b>${esc(c.email)}</b>.</div>`
    : r.erro
      ? `<div class="flash erro">${icon('info')}O e-mail não saiu (${esc(r.erro)}). Mande o link abaixo pelo WhatsApp.</div>`
      : `<div class="flash erro">${icon('info')}O envio de e-mail ainda não está configurado (falta RESEND_API_KEY). Mande o link abaixo para ${esc(c.nome)}.</div>`;
  const body = `<div class="wrap stack"><div class="card"><h2>${icon('mail')} Convite para ${esc(c.nome)}</h2>${status}
<label>Link do convite <span class="muted">(vale ${DIAS} dias e só funciona uma vez)</span></label>
<div class="row"><input id="link-convite" value="${esc(r.link)}" readonly class="grow" style="width:auto" onclick="this.select()">
<button type="button" class="sec" data-copy="#link-convite">${icon('copy')}Copiar</button></div>
<div class="row" style="margin-top:16px"><a class="btn" href="${ABA}">Voltar para a equipe</a></div></div></div>`;
  return render(req, reply, { title: 'Convite', active: 'configuracoes', body });
}

const convitePendente = (token: string) =>
  one<Convite>('SELECT id, email, nome, papel, expira_em, usado_em FROM convites WHERE token_hash = $1 AND usado_em IS NULL AND expira_em > now()', [tokenHash(token)]);

const sugestaoUsuario = (email: string) =>
  email
    .split('@')[0]
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 40);

/** Rotas do admin (dentro do painel, com login). */
export async function convitesAdminRoutes(app: FastifyInstance, opts: ConviteOpts = {}) {
  app.post<{ Body: Record<string, string> }>('/painel/convites', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const b = req.body ?? {};
    const nome = String(b.nome ?? '').trim().slice(0, 80);
    const email = String(b.email ?? '').trim().toLowerCase().slice(0, 200);
    const papel = b.papel === 'admin' ? 'admin' : 'atendente';
    if (!nome) return back(reply, ABA, { erro: 'Informe o nome.' });
    if (!EMAIL_RE.test(email)) return back(reply, ABA, { erro: 'E-mail inválido.' });
    if (await one('SELECT 1 FROM usuarios WHERE lower(email) = $1', [email])) return back(reply, ABA, { erro: 'Já existe alguém da equipe com esse e-mail.' });
    // um convite pendente por e-mail: o novo substitui o anterior
    await query('DELETE FROM convites WHERE lower(email) = $1 AND usado_em IS NULL', [email]);
    const c = (await one<Convite>(
      `INSERT INTO convites (token_hash, email, nome, papel, criado_por, expira_em) VALUES ($1, $2, $3, $4, $5, now())
       RETURNING id, email, nome, papel, expira_em, usado_em`,
      [tokenHash(randomBytes(24).toString('base64url')), email, nome, papel, req.usuario!.id],
    ))!;
    return telaLink(req, reply, c, await emitir(c, req.usuario!.nome, opts));
  });

  app.post<{ Params: { id: string } }>('/painel/convites/:id/reenviar', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const c = await one<Convite>('SELECT id, email, nome, papel, expira_em, usado_em FROM convites WHERE id = $1 AND usado_em IS NULL', [Number(req.params.id) || 0]);
    if (!c) return back(reply, ABA, { erro: 'Convite não encontrado.' });
    return telaLink(req, reply, c, await emitir(c, req.usuario!.nome, opts));
  });

  app.post<{ Params: { id: string } }>('/painel/convites/:id/cancelar', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    await query('DELETE FROM convites WHERE id = $1 AND usado_em IS NULL', [Number(req.params.id) || 0]);
    return back(reply, ABA, { ok: 'Convite cancelado.' });
  });
}

/** Página pública do convite (fora do login). */
export async function convitePublicoRoutes(app: FastifyInstance) {
  const invalido = (reply: FastifyReply) =>
    reply
      .code(410)
      .type('text/html; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .send(
        authPage(
          'Convite inválido',
          `<div class="card" style="text-align:center"><div class="brand" style="justify-content:center"><span class="mark">${marca.sigla}</span></div>${icon('info')}<h1 style="margin:8px 0">Convite inválido</h1><p class="muted">Este link expirou ou já foi usado. Peça um convite novo para quem administra o painel.</p><a class="btn" href="/entrar">Ir para o login</a></div>`,
        ),
      );

  const form = (token: string, c: Convite, q: Record<string, string>, v: { usuario?: string; nome?: string } = {}) =>
    authPage(
      'Criar acesso',
      `<form class="card" method="post" action="/convite/${esc(token)}">
  <div class="brand">${brandHtml('')}</div>
  <h1 style="margin-bottom:4px">Bem-vindo(a) à equipe!</h1><p class="muted" style="margin:0 0 6px">Convite para <b>${esc(c.email)}</b> como ${c.papel === 'admin' ? 'administrador' : 'atendente'}. Escolha como vai entrar.</p>
  ${flash(q)}
  <label for="n">Seu nome</label><input id="n" name="nome" value="${esc(v.nome ?? c.nome)}" required maxlength="80">
  <label for="u">Usuário (login)</label><input id="u" name="usuario" value="${esc(v.usuario ?? sugestaoUsuario(c.email))}" autocomplete="username" autocapitalize="none" required pattern="[a-zA-Z0-9._-]{3,40}" title="3 a 40 letras, números, ponto, traço">
  <label for="s">Senha</label><input id="s" name="senha" type="password" autocomplete="new-password" required minlength="8">
  <label for="s2">Repita a senha</label><input id="s2" name="senha2" type="password" autocomplete="new-password" required minlength="8">
  <button>${icon('check')}Criar acesso e entrar</button>
</form>`,
    );

  app.get<{ Params: { token: string } }>('/convite/:token', async (req, reply) => {
    const c = await convitePendente(req.params.token);
    if (!c) return invalido(reply);
    return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-store').header('Referrer-Policy', 'same-origin').send(form(req.params.token, c, {}));
  });

  app.post<{ Params: { token: string }; Body: Record<string, string> }>('/convite/:token', async (req, reply) => {
    if (!sameOrigin(req))
      return reply
        .code(403)
        .type('text/html; charset=utf-8')
        .send(authPage('Tente de novo', `<div class="card" style="text-align:center">${icon('info')}<h1 style="margin:8px 0">Não deu para confirmar</h1><p class="muted">Abra o link do convite de novo e envie o formulário por ele.</p><a class="btn" href="/convite/${esc(req.params.token)}">Abrir o convite</a></div>`));
    const c = await convitePendente(req.params.token);
    if (!c) return invalido(reply);
    const b = req.body ?? {};
    const nome = String(b.nome ?? '').trim().slice(0, 80);
    const usuario = String(b.usuario ?? '').trim().toLowerCase();
    const senha = String(b.senha ?? '');
    const de_novo = (erro: string) => reply.code(400).type('text/html; charset=utf-8').header('Cache-Control', 'no-store').send(form(req.params.token, c, { erro }, { nome, usuario }));
    if (!nome) return de_novo('Informe seu nome.');
    if (!/^[a-z0-9._-]{3,40}$/.test(usuario)) return de_novo('Usuário: 3 a 40 letras, números, ponto ou traço.');
    const e = validarSenha(senha);
    if (e) return de_novo(e);
    if (senha !== String(b.senha2 ?? '')) return de_novo('As duas senhas não são iguais.');
    let id: number;
    try {
      const u = await one<{ id: number }>('INSERT INTO usuarios (usuario, nome, senha_hash, papel, email) VALUES ($1, $2, $3, $4, $5) RETURNING id', [
        usuario,
        nome,
        await hashPassword(senha),
        c.papel,
        c.email,
      ]);
      id = u!.id;
    } catch (err) {
      return de_novo(pgErr(err, 'Esse usuário já existe. Escolha outro.'));
    }
    await query('UPDATE convites SET usado_em = now(), usuario_id = $2 WHERE id = $1', [c.id, id]);
    await startSession(reply, id, req.headers['user-agent']);
    return reply.redirect('/painel/inicio?ok=' + encodeURIComponent(`Bem-vindo(a), ${nome.split(' ')[0]}!`), 303);
  });
}
