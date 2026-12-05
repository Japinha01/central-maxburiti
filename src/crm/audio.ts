import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Formatos de áudio que a Meta aceita (OGG só com Opus). */
const ACEITOS = ['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg'];

const semParametros = (mime: string) => mime.split(';')[0].trim().toLowerCase();

let ffmpegOk: Promise<boolean> | undefined;
export const temFfmpeg = () =>
  (ffmpegOk ??= new Promise((ok) => execFile('ffmpeg', ['-version'], { timeout: 5000 }, (err) => ok(!err))));

function ffmpeg(args: string[]) {
  return new Promise<void>((ok, falha) =>
    execFile('ffmpeg', args, { timeout: 60_000 }, (err, _out, stderr) => (err ? falha(new Error(String(stderr || err.message).trim().split('\n').pop())) : ok())),
  );
}

/**
 * Áudio gravado no navegador vira mensagem de voz do WhatsApp (OGG/Opus, mono).
 * O Chrome grava em WebM, que a Meta não aceita; o Safari grava em MP4/AAC, que ela aceita.
 * Sem ffmpeg, manda como está quando o formato já é aceito.
 */
export async function prepararVoz(file: { data: Buffer; mime: string; filename: string }): Promise<{ data: Buffer; mime: string; filename: string; voz: boolean }> {
  const mime = semParametros(file.mime);
  if (!(await temFfmpeg())) {
    if (ACEITOS.includes(mime)) return { ...file, mime, voz: false };
    throw new Error('o servidor precisa do ffmpeg para converter o áudio gravado');
  }
  const dir = await mkdtemp(join(tmpdir(), 'voz-'));
  try {
    const ent = join(dir, 'entrada');
    const sai = join(dir, 'voz.ogg');
    await writeFile(ent, file.data);
    await ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', ent, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip', sai]);
    return { data: await readFile(sai), mime: 'audio/ogg', filename: 'audio.ogg', voz: true };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
