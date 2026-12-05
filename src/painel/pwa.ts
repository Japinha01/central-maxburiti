import { readFileSync } from 'node:fs';
import { condominio, marca } from '../perfil.js';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { CSS, CSS_HASH, JS, JS_HASH } from './static.js';
import { authPage, icon } from './ui.js';

/** Arquivos estáticos, manifesto e service worker: o painel vira um app instalável. */

const ICONS = ['icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
const iconData = new Map<string, Buffer>();
for (const name of ICONS) {
  try {
    iconData.set(name, readFileSync(resolve(process.cwd(), 'public', name)));
  } catch {
    /* sem ícone, o app ainda funciona */
  }
}

const MANIFEST = JSON.stringify({
  name: marca.app,
  short_name: marca.app,
  description: condominio
    ? `Conversas do WhatsApp, chamados, avisos e moradores ${marca.quem}.`
    : 'Conversas do WhatsApp, funil de leads e bot de atendimento da JapaX.',
  id: '/painel/inicio',
  start_url: '/painel/inicio',
  scope: '/',
  display: 'standalone',
  background_color: marca.cor,
  theme_color: marca.cor,
  lang: 'pt-BR',
  icons: [
    { src: '/static/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/static/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/static/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
  shortcuts: [
    { name: 'Conversas', url: '/painel/conversas' },
    condominio ? { name: 'Chamados', url: '/painel/chamados' } : { name: 'Funil', url: '/painel/funil' },
  ],
});

// Network-first: o painel sempre mostra dados atuais; sem internet, mostra a página offline.
const SW = `const V='${CSS_HASH}-${JS_HASH}';
const SHELL=['/offline','/static/app.${CSS_HASH}.css','/static/app.${JS_HASH}.js','/static/icon-192.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{
  const r=e.request;if(r.method!=='GET')return;
  const u=new URL(r.url);if(u.origin!==location.origin)return;
  if(u.pathname.startsWith('/static/')){e.respondWith(caches.match(r).then(m=>m||fetch(r)));return;}
  if(r.mode==='navigate'){e.respondWith(fetch(r).catch(()=>caches.match('/offline')));}
});
self.addEventListener('push',e=>{
  let d={};try{d=e.data?e.data.json():{};}catch(_){d={body:e.data&&e.data.text()};}
  e.waitUntil(self.registration.showNotification(d.title||${JSON.stringify(marca.app)},{body:d.body||'',icon:'/static/icon-192.png',badge:'/static/icon-192.png',tag:d.tag,renotify:true,data:{url:d.url||'/painel/inicio'}}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();const url=(e.notification.data&&e.notification.data.url)||'/painel/inicio';
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{for(const c of cs){if('focus' in c){c.navigate(url).catch(()=>{});return c.focus();}}return self.clients.openWindow(url);}));
});`;

export async function pwaRoutes(app: FastifyInstance) {
  const longCache = 'public, max-age=31536000, immutable';
  app.get(`/static/app.${CSS_HASH}.css`, async (_req, reply) => reply.type('text/css; charset=utf-8').header('Cache-Control', longCache).send(CSS));
  app.get(`/static/app.${JS_HASH}.js`, async (_req, reply) => reply.type('text/javascript; charset=utf-8').header('Cache-Control', longCache).send(JS));
  app.get<{ Params: { name: string } }>('/static/:name', async (req, reply) => {
    const data = iconData.get(req.params.name);
    if (!data) return reply.code(404).send('não encontrado');
    return reply.type('image/png').header('Cache-Control', 'public, max-age=604800').send(data);
  });
  app.get('/manifest.webmanifest', async (_req, reply) => reply.type('application/manifest+json').header('Cache-Control', 'public, max-age=3600').send(MANIFEST));
  app.get('/sw.js', async (_req, reply) => reply.type('text/javascript; charset=utf-8').header('Cache-Control', 'no-cache').header('Service-Worker-Allowed', '/').send(SW));
  app.get('/offline', async (_req, reply) =>
    reply
      .type('text/html; charset=utf-8')
      .send(
        authPage(
          'Sem conexão',
          `<div class="card" style="text-align:center"><div class="brand" style="justify-content:center"><span class="mark">${marca.sigla}</span></div>${icon('info')}<h1 style="margin:8px 0">Sem conexão</h1><p class="muted">Verifique a internet e tente de novo.</p><button onclick="location.reload()">Tentar de novo</button></div>`,
        ),
      ),
  );
}
