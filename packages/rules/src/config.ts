/**
 * Configuração das regras. Todos os valores vêm de backend/GAME_RULES.md e podem ser
 * ajustados sem mudar o código. Itens marcados "premissa" ainda aguardam confirmação.
 */
export interface RulesConfig {
  /** Pontos para vencer a partida (partida única). */
  targetScore: number;
  /** Tempo por jogada, em segundos (o servidor dispara TIMEOUT). 0 = partida sem relógio. */
  turnSeconds: number;
  /**
   * Contagem automática: os pontos da mesa vão direto para quem jogou (sem múltipla
   * escolha), o galo é marcado sozinho quando acontece e o passe é feito pelo árbitro
   * quando a pessoa não tem pedra que encaixa. false = modo manual (cantar, Galo, Passei).
   */
  autoScoring: boolean;
  openingWithoutDouble: number;
  simplePass: number;
  dominoWithDouble: number;
  galo: number;
  galoFalseCall: number;
  galoMissed: number;
  fourDoubles: number;
  fiveDoubles: number;
  /** Premissa: no galo, os 3 passes não pontuam como passe simples. */
  galoReplacesPasses: boolean;
  /** Premissa: o bucho só pode ser furado depois que os dois lados da saída receberam pedra. */
  buchoAfterBothSides: boolean;
  /** Premissa: depois de jogo fechado, a mão seguinte sai com a carroça de sena. */
  afterBlockedStartsWithDoubleSix: boolean;
}

export const defaultConfig: RulesConfig = {
  targetScore: 200,
  turnSeconds: 20,
  autoScoring: false,
  openingWithoutDouble: 20,
  simplePass: 20,
  dominoWithDouble: 20,
  galo: 50,
  galoFalseCall: 50,
  galoMissed: 50,
  fourDoubles: 40,
  fiveDoubles: 50,
  galoReplacesPasses: true,
  buchoAfterBothSides: true,
  afterBlockedStartsWithDoubleSix: true,
};
