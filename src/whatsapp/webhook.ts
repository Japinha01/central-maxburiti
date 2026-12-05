/** Lê o payload do webhook da Meta e devolve só o que o CRM precisa. */

export interface IncomingMessage {
  waMessageId: string;
  from: string;
  profileName?: string;
  type: string;
  text?: string;
  mediaId?: string;
  mediaMime?: string;
  mediaName?: string;
  timestamp?: Date;
  /** Cartões de contato compartilhados (type "contacts"). */
  contatos?: Cartao[];
  /** Veio de um anúncio "Clique para WhatsApp" (Instagram/Facebook). */
  anuncio?: { titulo?: string };
  /** Resposta de formulário (WhatsApp Flow, interactive.type = nfm_reply): token e campos preenchidos. */
  formulario?: Formulario;
}

export interface Formulario {
  token: string;
  dados: Record<string, unknown>;
}

/** Lê o response_json do Flow (vem como texto JSON). flow_token separa chamado, vaga e cadastro. */
export function lerFormulario(nfm: any): Formulario | undefined {
  let dados: any = nfm?.response_json;
  if (typeof dados === 'string') {
    try {
      dados = JSON.parse(dados);
    } catch {
      return undefined;
    }
  }
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return undefined;
  const { flow_token, ...resto } = dados;
  return { token: typeof flow_token === 'string' ? flow_token.slice(0, 200) : '', dados: resto };
}

export interface Cartao {
  nome: string;
  telefones: { numero: string; wa_id?: string; tipo?: string }[];
  emails: string[];
  empresa?: string;
  cargo?: string;
}

const txt = (v: unknown, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

export function lerCartoes(lista: any[]): Cartao[] {
  return (Array.isArray(lista) ? lista : []).slice(0, 10).map((c: any) => ({
    nome: txt(c?.name?.formatted_name) || [txt(c?.name?.first_name), txt(c?.name?.last_name)].filter(Boolean).join(' ') || 'Contato',
    telefones: (Array.isArray(c?.phones) ? c.phones : [])
      .slice(0, 5)
      .map((p: any) => ({ numero: txt(p?.phone, 40), wa_id: txt(p?.wa_id, 20) || undefined, tipo: txt(p?.type, 20) || undefined }))
      .filter((p: { numero: string }) => p.numero),
    emails: (Array.isArray(c?.emails) ? c.emails : []).map((e: any) => txt(e?.email, 120)).filter(Boolean).slice(0, 3),
    empresa: txt(c?.org?.company, 120) || undefined,
    cargo: txt(c?.org?.title, 80) || undefined,
  }));
}

export interface StatusUpdate {
  waMessageId: string;
  recipient: string;
  status: string;
  error?: string;
}

const MEDIA = ['image', 'video', 'audio', 'voice', 'document', 'sticker'];

function describe(m: any): { text?: string; mediaId?: string; mediaMime?: string; mediaName?: string; contatos?: Cartao[]; formulario?: Formulario } {
  switch (m.type) {
    case 'text':
      return { text: m.text?.body };
    case 'button':
      return { text: m.button?.text };
    case 'interactive': {
      const i = m.interactive ?? {};
      if (i.type === 'button_reply') return { text: i.button_reply?.title };
      if (i.type === 'list_reply') return { text: i.list_reply?.title };
      if (i.type === 'nfm_reply') {
        const formulario = lerFormulario(i.nfm_reply);
        return { text: '[resposta de formulário]', ...(formulario ? { formulario } : {}) };
      }
      return { text: '[interação]' };
    }
    case 'location': {
      const l = m.location ?? {};
      const nome = [l.name, l.address].filter(Boolean).join(' - ');
      return { text: `📍 ${nome ? nome + ' ' : ''}https://maps.google.com/?q=${l.latitude},${l.longitude}` };
    }
    case 'contacts': {
      const contatos = lerCartoes(m.contacts);
      return { text: `👤 ${contatos.map((c) => c.nome).join(', ')}`, contatos };
    }
    case 'reaction':
      return { text: `reagiu ${m.reaction?.emoji ?? ''}` };
    default:
      if (MEDIA.includes(m.type)) {
        const media = m[m.type] ?? {};
        return { text: media.caption, mediaId: media.id, mediaMime: media.mime_type, mediaName: media.filename };
      }
      return { text: `[${m.type}]` };
  }
}

export function parseMessages(body: any): IncomingMessage[] {
  const out: IncomingMessage[] = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const value = change?.value;
      const names = new Map<string, string>((value?.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
      for (const m of value?.messages ?? []) {
        if (!m?.id || !m?.from) continue;
        out.push({
          waMessageId: m.id,
          from: m.from,
          profileName: names.get(m.from),
          type: m.type === 'voice' ? 'audio' : m.type,
          timestamp: m.timestamp ? new Date(Number(m.timestamp) * 1000) : undefined,
          ...describe(m),
          ...(m.referral && (m.referral.source_type === 'ad' || m.referral.ctwa_clid) ? { anuncio: { titulo: txt(m.referral.headline, 120) || undefined } } : {}),
        });
      }
    }
  }
  return out;
}

export function parseStatuses(body: any): StatusUpdate[] {
  const out: StatusUpdate[] = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      for (const s of change?.value?.statuses ?? []) {
        out.push({
          waMessageId: s.id,
          recipient: s.recipient_id,
          status: s.status,
          error: s.errors?.[0] ? (s.errors[0].error_data?.details ?? s.errors[0].title) : undefined,
        });
      }
    }
  }
  return out;
}
