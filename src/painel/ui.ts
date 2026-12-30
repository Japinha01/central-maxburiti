import { CSS_HASH, JS_HASH } from './static.js';
import type { Usuario } from './auth.js';
import { condominio, marca } from '../perfil.js';

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const TZ = 'America/Sao_Paulo';
const dia = (x: Date) => new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, dateStyle: 'short' }).format(x);

export function hora(d: Date | string | null | undefined): string {
  if (!d) return '';
  const date = new Date(d);
  const now = new Date();
  if (dia(date) === dia(now)) return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(date);
  if (dia(date) === dia(new Date(now.getTime() - 86400000))) return 'ontem';
  return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(date);
}
export const soHora = (d: Date | string) => new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(d));
export function diaLabel(d: Date | string): string {
  const date = new Date(d);
  const now = new Date();
  if (dia(date) === dia(now)) return 'Hoje';
  if (dia(date) === dia(new Date(now.getTime() - 86400000))) return 'Ontem';
  return new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: 'long', year: 'numeric' }).format(date);
}
export const diaKey = (d: Date | string) => dia(new Date(d));
export const dataHora = (d: Date | string | null | undefined) =>
  d ? new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }).format(new Date(d)) : '';

export function brl(centavos: number | null | undefined): string {
  if (centavos == null) return '';
  return (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
export function brlCurto(centavos: number): string {
  const v = centavos / 100;
  if (v >= 1_000_000) return `R$ ${(v / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`;
  if (v >= 10_000) return `R$ ${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
  return brl(centavos);
}

/** "1.500,00", "1500", "R$ 1.500" → centavos. Vazio → null. */
export function parseBrl(input: string | undefined): number | null {
  const s = (input ?? '').replace(/[R$\s]/g, '');
  if (!s) return null;
  const normalized = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/\.(?=\d{3}(\D|$))/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

// ------------------------------------------------------------------ ícones (traço, estilo Lucide)
const P: Record<string, string> = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12z"/>',
  board: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="10" rx="1.5"/><rect x="17" y="4" width="4" height="13" rx="1.5"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4"/><circle cx="12" cy="3" r="1"/><circle cx="9" cy="14" r="1.2"/><circle cx="15" cy="14" r="1.2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14a6.5 6.5 0 0 1 3.5 6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v5"/>',
  clip: '<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  swap: '<path d="M7 7h13l-4-4"/><path d="M17 17H4l4 4"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  plug: '<path d="M9 2v6"/><path d="M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0z"/><path d="M12 18v4"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 15h10l1-15"/>',
  mais: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0 5 5L21 13l-8 8a2.8 2.8 0 0 1-4-4l8-8-1.3-1.3a4 4 0 0 0-1-1.4z"/><path d="M14.7 6.3 17 4l3 3-2.3 2.3"/>',
  building: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1"/><path d="M10 21v-3h4v3"/>',
  megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h3l6 4V6L7 10H4a1 1 0 0 0-1 1z"/><path d="M17 8a5 5 0 0 1 0 8"/><path d="M7 14l1 5h3l-1-4.5"/>',
  rocket: '<path d="M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z"/><path d="M9 12H4s.6-3 2-4c1.6-1.1 5 0 5 0"/><path d="M12 15v5s3-.6 4-2c1.1-1.6 0-5 0-5"/>',
};
export const icon = (n: string, extra = '') => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true" ${extra}>${P[n] ?? ''}</svg>`;

// ------------------------------------------------------------------ peças visuais
export const hue = (seed: string | number) => {
  const s = String(seed);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return Math.round((h * 137.508) % 360); // ângulo dourado: ids vizinhos ganham cores bem diferentes
};
export function initials(nome: string): string {
  const p = nome.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!p.length) return '?';
  return ((p[0][0] ?? '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}
export const avatar = (nome: string, seed: string | number, cls = '') => `<span class="av ${cls}" style="--h:${hue(seed)}">${esc(initials(nome))}</span>`;

export interface ProjetoNav {
  id: number;
  nome: string;
  cor: string;
  logo_versao: number;
  tem_logo: boolean;
  tipo: 'produto' | 'equipe';
}
export const plogo = (p: Pick<ProjetoNav, 'id' | 'nome' | 'cor' | 'logo_versao' | 'tem_logo'>, cls = '') =>
  p.tem_logo
    ? `<img class="plogo ${cls}" src="/painel/projetos/${p.id}/logo?v=${p.logo_versao}" alt="">`
    : `<span class="plogo ${cls}" style="--c:${esc(p.cor)}">${esc(initials(p.nome).slice(0, 1))}</span>`;

export function flash(q: Record<string, string | undefined>) {
  return (
    (q.erro ? `<div class="flash erro">${icon('info')}${esc(q.erro)}</div>` : '') + (q.ok ? `<div class="flash ok">${icon('check')}${esc(q.ok)}</div>` : '')
  );
}

export interface Shell {
  title: string;
  active: string; // inicio | conversas | funil | p<ID> | bot | config | chamados | moradores | equipe | transmissoes
  usuario: Usuario;
  projetos: ProjetoNav[];
  naoLidas: number;
  body: string;
  full?: boolean; // conteúdo ocupa a tela toda, sem margem
  topActions?: string;
  hideTopMobile?: boolean;
  back?: string;
}

function head(title: string) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${marca.cor}">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="${esc(marca.app)}">
<script>try{var c=document.documentElement.classList;if(localStorage.getItem('crm.side')==='mini')c.add('side-mini');if(localStorage.getItem('crm.ficha')==='off')c.add('ficha-off')}catch(e){}</script>
<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/static/icon-192.png"><link rel="apple-touch-icon" href="/static/icon-180.png">
<link rel="stylesheet" href="/static/app.${CSS_HASH}.css">
<title>${esc(title)} · ${esc(marca.app)}</title></head>`;
}

/** Logotipo (sigla + nome) usado no menu, no login e nos convites. */
export const brandHtml = (cls = 'bt') => `<span class="mark">${marca.sigla}</span><span class="${cls}">${esc(marca.titulo)}<small>${esc(marca.sub)}</small></span>`;

export function authPage(title: string, body: string) {
  return `${head(title)}<body><div class="auth">${body}</div><script src="/static/app.${JS_HASH}.js" defer></script></body></html>`;
}

export function page(s: Shell) {
  const isAdmin = s.usuario.papel === 'admin';
  const on = (k: string) => (s.active === k ? 'on' : '');
  const navProjeto = (p: ProjetoNav) => `<a class="${on(`p${p.id}`)}" href="/painel/projetos/${p.id}" title="${esc(p.nome)}">${plogo(p)}<span class="nm">${esc(p.nome)}</span></a>`;
  const unread = s.naoLidas ? `<span class="badge">${s.naoLidas > 99 ? '99+' : s.naoLidas}</span>` : '';
  const nav = condominio
    ? `
<a class="${on('inicio')}" href="/painel/inicio" title="Início">${icon('home')}<span class="nm">Início</span></a>
<a class="${on('conversas')}" href="/painel/conversas" title="Conversas">${icon('chat')}<span class="nm">Conversas</span>${unread}</a>
<a class="${on('chamados')}" href="/painel/chamados" title="Chamados">${icon('wrench')}<span class="nm">Chamados</span></a>
${isAdmin ? `<a class="${on('transmissoes')}" href="/painel/transmissoes" title="Avisos">${icon('megaphone')}<span class="nm">Avisos</span></a>` : ''}
<a class="${on('moradores')}" href="/painel/moradores" title="Moradores">${icon('building')}<span class="nm">Moradores</span></a>
<a class="${on('bot')}" href="/painel/bot" title="Assistente">${icon('bot')}<span class="nm">Assistente</span></a>
${isAdmin ? `<a class="${on('equipe')}" href="/painel/configuracoes?aba=usuarios" title="Equipe">${icon('users')}<span class="nm">Equipe</span></a>` : ''}
<div class="sec-title"></div>
<a class="${on('config')}" href="/painel/configuracoes" title="Minha conta">${icon('user')}<span class="nm">Minha conta</span></a>`
    : `
<a class="${on('inicio')}" href="/painel/inicio" title="Início">${icon('home')}<span class="nm">Início</span></a>
<a class="${on('conversas')}" href="/painel/conversas" title="Conversas">${icon('chat')}<span class="nm">Conversas</span>${unread}</a>
<a class="${on('funil')}" href="/painel/funil" title="Funil">${icon('board')}<span class="nm">Funil</span></a>
<div class="sec-title">Projetos</div>
${s.projetos.filter((p) => p.tipo !== 'equipe').map(navProjeto).join('')}
${s.projetos.some((p) => p.tipo === 'equipe') ? `<div class="sec-title">Funis da equipe</div>${s.projetos.filter((p) => p.tipo === 'equipe').map(navProjeto).join('')}` : ''}
<div class="sec-title">Gestão</div>
<a class="${on('bot')}" href="/painel/bot" title="Bot de atendimento">${icon('bot')}<span class="nm">Bot de atendimento</span></a>
${isAdmin ? `<a class="${on('transmissoes')}" href="/painel/transmissoes" title="Transmissões">${icon('rocket')}<span class="nm">Transmissões</span></a><a class="${on('templates')}" href="/painel/templates" title="Templates">${icon('mail')}<span class="nm">Templates</span></a>` : ''}
<a class="${on('config')}" href="/painel/configuracoes" title="Configurações">${icon('gear')}<span class="nm">${isAdmin ? 'Configurações' : 'Minha conta'}</span></a>`;

  const tab = (k: string, href: string, ic: string, label: string, extra = '') =>
    `<a class="${s.active === k || (!condominio && k === 'funil' && s.active.startsWith('p')) ? 'on' : ''}" href="${href}">${icon(ic)}${label}${extra}</a>`;

  return `${head(s.title)}<body>
<div class="app">
  <aside class="side">
    <div class="brandrow"><a class="brand" href="/painel/inicio">${brandHtml()}</a>
    <button class="icon sidetoggle" data-toggle-side title="Recolher menu" aria-label="Recolher ou expandir o menu">${icon('panel')}</button></div>
    <nav class="nav">${nav}</nav>
    <div class="me">${avatar(s.usuario.nome, s.usuario.id, 'sm')}<div class="who"><b>${esc(s.usuario.nome)}</b><span>${isAdmin ? 'Administrador' : condominio ? 'Equipe' : 'Atendente'}</span></div>
      <form method="post" action="/sair"><button class="icon" title="Sair" aria-label="Sair">${icon('logout')}</button></form></div>
  </aside>
  <div class="content">
    <header class="top ${s.hideTopMobile ? 'hide-m' : ''}">${s.back ? `<a class="btn ghost icon back" href="${s.back}">${icon('back')}</a>` : ''}<h1 class="grow">${esc(s.title)}</h1>${s.topActions ?? ''}</header>
    <main class="page ${s.full ? 'full' : ''}">${s.body}</main>
  </div>
</div>
<nav class="tabbar">${
    condominio
      ? `
  ${tab('inicio', '/painel/inicio', 'home', 'Início')}
  ${tab('conversas', '/painel/conversas', 'chat', 'Conversas', `<span data-unread>${unread}</span>`)}
  ${tab('chamados', '/painel/chamados', 'wrench', 'Chamados')}
  ${isAdmin ? tab('transmissoes', '/painel/transmissoes', 'megaphone', 'Avisos') : tab('moradores', '/painel/moradores', 'building', 'Moradores')}
  <details class="mais"><summary class="${['bot', 'equipe', 'config', ...(isAdmin ? ['moradores'] : [])].includes(s.active) ? 'on' : ''}">${icon('mais')}Mais</summary><div class="folha">
    ${isAdmin ? tab('moradores', '/painel/moradores', 'building', 'Moradores') : ''}
    ${tab('bot', '/painel/bot', 'bot', 'Assistente')}
    ${isAdmin ? tab('equipe', '/painel/configuracoes?aba=usuarios', 'users', 'Equipe') : ''}
    ${tab('config', '/painel/configuracoes', 'user', 'Minha conta')}
  </div></details>`
      : `
  ${tab('inicio', '/painel/inicio', 'home', 'Início')}
  ${tab('conversas', '/painel/conversas', 'chat', 'Conversas', `<span data-unread>${unread}</span>`)}
  ${tab('funil', '/painel/funil', 'board', 'Funil')}
  ${tab('bot', '/painel/bot', 'bot', 'Bot')}
  ${tab('config', '/painel/configuracoes', 'gear', 'Ajustes')}`
  }
</nav>
<script src="/static/app.${JS_HASH}.js" defer></script>
</body></html>`;
}
