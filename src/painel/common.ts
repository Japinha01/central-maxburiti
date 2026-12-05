import type { FastifyReply, FastifyRequest } from 'fastify';
import { one, query } from '../db.js';
import { page, type ProjetoNav, type Shell } from './ui.js';

export const int = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export function back(reply: FastifyReply, url: string, msg?: { ok?: string; erro?: string }) {
  const sep = url.includes('?') ? '&' : '?';
  const qs = msg?.erro ? `${sep}erro=${encodeURIComponent(msg.erro)}` : msg?.ok ? `${sep}ok=${encodeURIComponent(msg.ok)}` : '';
  return reply.redirect(url + qs, 303);
}

/** Só aceita voltar para dentro do painel. */
export const safeNext = (v: unknown, fallback = '/painel/inicio') => (typeof v === 'string' && /^\/painel(\/|$|\?)/.test(v) ? v : fallback);

export const projetosNav = () =>
  query<ProjetoNav>('SELECT id, nome, cor, tipo, logo_versao, logo IS NOT NULL AS tem_logo FROM projetos WHERE NOT arquivado ORDER BY ordem, id');

export async function naoLidasTotal(u: { id: number; papel: string }): Promise<number> {
  return (
    (await one<{ n: number }>("SELECT COALESCE(sum(nao_lidas), 0)::int AS n FROM leads WHERE arquivado_em IS NULL AND bloqueado_em IS NULL AND ($1 = 'admin' OR responsavel_id IS NULL OR responsavel_id = $2)", [u.papel, u.id]))?.n ?? 0
  );
}

/** Monta a página com menu lateral, contadores e usuário logado. */
export async function render(req: FastifyRequest, reply: FastifyReply, s: Omit<Shell, 'usuario' | 'projetos' | 'naoLidas'>) {
  const [projetos, naoLidas] = await Promise.all([projetosNav(), naoLidasTotal(req.usuario!)]);
  return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-store').send(page({ ...s, usuario: req.usuario!, projetos, naoLidas }));
}

export function requireAdmin(req: FastifyRequest, reply: FastifyReply): boolean {
  if (req.usuario?.papel === 'admin') return true;
  reply.code(403).type('text/plain').send('Só administradores podem fazer isso.');
  return false;
}

export const pgErr = (err: unknown, dup: string) => ((err as any)?.code === '23505' ? dup : (err as Error).message);
