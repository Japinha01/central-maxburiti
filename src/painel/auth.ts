import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { one, query } from '../db.js';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export interface Usuario {
  id: number;
  usuario: string;
  nome: string;
  papel: 'admin' | 'atendente';
}

declare module 'fastify' {
  interface FastifyRequest {
    usuario?: Usuario;
  }
}

export const COOKIE = 'crm_sessao';
const SESSION_DAYS = 30;

export async function hashPassword(senha: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(senha, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(senha: string, stored: string): Promise<boolean> {
  const [alg, saltB64, keyB64] = stored.split('$');
  if (alg !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const got = await scrypt(senha, Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(got, expected);
}

export function validarSenha(senha: string): string | null {
  if (senha.length < 8) return 'A senha precisa ter pelo menos 8 caracteres.';
  if (senha.length > 200) return 'Senha longa demais.';
  return null;
}

export const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');

/** Primeiro uso: cria o usuário admin com ADMIN_USER / ADMIN_PASSWORD do .env. */
export async function bootstrapAdmin() {
  const existe = await one("SELECT 1 FROM usuarios WHERE papel <> 'agente' LIMIT 1");
  if (existe || !config.ADMIN_PASSWORD) return;
  await query("INSERT INTO usuarios (usuario, nome, senha_hash, papel) VALUES ($1, $2, $3, 'admin') ON CONFLICT DO NOTHING", [
    config.ADMIN_USER.toLowerCase(),
    'Administrador',
    await hashPassword(config.ADMIN_PASSWORD),
  ]);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookieHeader(value: string, maxAgeSeconds: number) {
  const secure = config.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

export async function startSession(reply: FastifyReply, usuarioId: number, userAgent?: string) {
  const token = randomBytes(32).toString('base64url');
  await query(`INSERT INTO sessoes (token_hash, usuario_id, expira_em, user_agent) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days', $3)`, [
    tokenHash(token),
    usuarioId,
    (userAgent ?? '').slice(0, 300),
  ]);
  await query('DELETE FROM sessoes WHERE expira_em < now()');
  reply.header('Set-Cookie', cookieHeader(token, SESSION_DAYS * 86400));
}

export async function endSession(req: FastifyRequest, reply: FastifyReply) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) await query('DELETE FROM sessoes WHERE token_hash = $1', [tokenHash(token)]);
  reply.header('Set-Cookie', cookieHeader('', 0));
}

export async function currentUser(req: FastifyRequest): Promise<Usuario | undefined> {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return undefined;
  return one<Usuario>(
    `SELECT u.id, u.usuario, u.nome, u.papel FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
     WHERE s.token_hash = $1 AND s.expira_em > now() AND u.ativo AND u.papel <> 'agente'`,
    [tokenHash(token)],
  );
}

/** Ao trocar a senha, derruba as outras sessões do usuário. */
export async function dropOtherSessions(req: FastifyRequest, usuarioId: number) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  await query('DELETE FROM sessoes WHERE usuario_id = $1 AND token_hash <> $2', [usuarioId, token ? tokenHash(token) : '']);
}

// Freio simples contra tentativa de senha: 8 erros por IP a cada 15 minutos.
const tentativas = new Map<string, { n: number; desde: number }>();
export function loginBloqueado(ip: string): boolean {
  const t = tentativas.get(ip);
  if (!t) return false;
  if (Date.now() - t.desde > 15 * 60_000) {
    tentativas.delete(ip);
    return false;
  }
  return t.n >= 8;
}
export function registrarFalha(ip: string) {
  const t = tentativas.get(ip);
  if (!t || Date.now() - t.desde > 15 * 60_000) tentativas.set(ip, { n: 1, desde: Date.now() });
  else t.n++;
}
export const limparFalhas = (ip: string) => tentativas.delete(ip);

/** Bloqueia POST vindo de outro site. */
export function sameOrigin(req: FastifyRequest): boolean {
  // Alguns navegadores mandam "Origin: null" (ex.: página com Referrer-Policy restrita); aí vale o Sec-Fetch-Site.
  const origin = req.headers.origin as string | undefined;
  const src = origin && origin !== 'null' ? origin : (req.headers.referer as string | undefined);
  if (!src) return req.headers['sec-fetch-site'] === 'same-origin';
  try {
    const host = (h: string) => {
      const u = new URL(`http://${h}`);
      return `${u.hostname}:${u.port}`;
    };
    return host(new URL(src).host) === host(String(req.headers.host ?? ''));
  } catch {
    return false;
  }
}
