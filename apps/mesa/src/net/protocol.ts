/**
 * Protocolo entre o anfitrião (árbitro) e os convidados, trafegando por WebRTC (PeerJS).
 *
 * Regra de ouro: o convidado só envia AÇÕES. Quem decide se a ação vale, aplica as
 * regras e distribui o estado é o anfitrião. Cada convidado recebe apenas a própria mão.
 */
import type { Arm, GameEvent, PlayerView } from '@domino/rules';

export const PROTOCOL = 1;
export const PEER_PREFIX = 'domino-';
/** Sem 0/O, 1/I/L, para o código não ser lido errado. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export type SeatKind = 'anfitriao' | 'convidado' | 'robo';

export interface SeatPublic {
  name: string;
  kind: SeatKind | 'vago';
  online: boolean;
}

/** Ações que um jogador pode pedir. O assento vem da conexão, nunca da mensagem. */
export type ClientAction =
  | { tipo: 'JOGAR_PECA'; peca: string; ponta?: Arm | 'opening'; anunciar4?: boolean }
  | { tipo: 'PASSAR' }
  | { tipo: 'COMPRAR' }
  | { tipo: 'CONTAR'; opcao: number }
  | { tipo: 'GALO' }
  | { tipo: 'CINCO_CARROCAS'; escolha: 'points' | 'reshuffle' }
  | { tipo: 'PROXIMA_MAO' }
  | { tipo: 'NOVA_PARTIDA' };

/** O que cada jogador enxerga: a visão do motor + nomes, jogadas válidas e relógio. */
export interface NetView extends PlayerView {
  code: string;
  names: [string, string, string, string];
  kinds: [SeatKind, SeatKind, SeatKind, SeatKind];
  online: [boolean, boolean, boolean, boolean];
  /** Jogadas válidas do próprio jogador (só na vez dele). */
  legal: { tile: string; arm: Arm | 'opening' }[];
  handPoints: [number, number];
  finishReason: string | null;
  targetScore: number;
  fiveDoubles: number;
  doublesDealtMine: number;
  /** Pedras de todos, só depois que a mão acaba. */
  revealed: string[][] | null;
  /** Tempo que falta para a vez atual, em ms (null se ninguém está no relógio). */
  turnMsLeft: number | null;
  /** Muda a cada passagem de vez (para o relógio e o aviso de "sua vez"). */
  turnSerial: number;
  isHost: boolean;
}

/** Configuração escolhida por quem cria a sala, antes de começar. */
export interface RoomConfig {
  /** true = 20 s por jogada (como era); false = sem relógio. */
  tempo: boolean;
  /** true = contagem, galo e passe automáticos; false = manual (cantar, Galo, Passei). */
  auto: boolean;
}
export const DEFAULT_ROOM_CONFIG: RoomConfig = { tempo: true, auto: false };

export type HostMessage =
  | { t: 'bemvindo'; seat: number; code: string }
  | { t: 'recusado'; motivo: 'sala-cheia' | 'partida-em-andamento' | 'versao' }
  | { t: 'sala'; code: string; seat: number; seats: SeatPublic[]; started: boolean; config: RoomConfig }
  /** Áudio da chamada: `s` é o assento de quem fala; `d`, o quadro comprimido em base64. */
  | { t: 'voz'; s: number; d: string }
  /** Quem está na chamada de voz (por assento). */
  | { t: 'vozes'; on: boolean[] }
  | { t: 'estado'; view: NetView; events: GameEvent[] }
  | { t: 'erro'; erro: string }
  | { t: 'ping'; at: number };

export type GuestMessage =
  | { t: 'ola'; v: number; jogadorId: string; nome: string }
  | { t: 'acao'; acao: ClientAction }
  | { t: 'pong'; at: number }
  | { t: 'voz'; d: string }
  | { t: 'voz-on'; on: boolean };

export function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

export function cleanCode(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[01IOL]/g, '').slice(0, 4);
}

export function cleanName(s: unknown): string {
  return String(s ?? '').replace(/[<>&"'`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16) || 'Jogador';
}

const ARMS = new Set(['left', 'right', 'up', 'down', 'opening']);

/** Valida o formato da ação recebida pela rede. Retorna null se for lixo. */
export function parseAction(raw: unknown): ClientAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  switch (a.tipo) {
    case 'JOGAR_PECA':
      if (typeof a.peca !== 'string' || !/^[0-6]-[0-6]$/.test(a.peca)) return null;
      if (a.ponta !== undefined && !ARMS.has(String(a.ponta))) return null;
      return { tipo: 'JOGAR_PECA', peca: a.peca, ponta: a.ponta as Arm | 'opening' | undefined, anunciar4: a.anunciar4 === true };
    case 'CONTAR':
      if (!Number.isInteger(a.opcao) || (a.opcao as number) < 0 || (a.opcao as number) > 3) return null;
      return { tipo: 'CONTAR', opcao: a.opcao as number };
    case 'CINCO_CARROCAS':
      if (a.escolha !== 'points' && a.escolha !== 'reshuffle') return null;
      return { tipo: 'CINCO_CARROCAS', escolha: a.escolha };
    case 'PASSAR': case 'COMPRAR': case 'GALO': case 'PROXIMA_MAO': case 'NOVA_PARTIDA':
      return { tipo: a.tipo };
    default:
      return null;
  }
}
