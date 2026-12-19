export type BotMode = "OPEN" | "BLIND";

export type WeatherType = "None" | "Sun" | "Rain" | "Sand" | "Hail";

export type StatusCondition = "none" | "par" | "slp" | "psn" | "tox" | "brn" | "frz";

export interface StatBoosts {
  atk: number;
  def: number;
  spa: number;
  spd: number;
  spe: number;
  accuracy: number;
  evasion: number;
}

export interface MoveSlot {
  name: string;
  pp: number;
  maxPp: number;
  disabled: boolean;
}

export interface PokemonState {
  species: string;
  level: number;
  hp: number;
  maxHp: number;
  hpPercent: number;
  status: StatusCondition;
  types: string[];
  ability: string | null;
  item: string | null;
  moves: MoveSlot[] | null;
  boosts: StatBoosts;
  fainted: boolean;
  isActive: boolean;
}

export interface SideState {
  active: PokemonState | null;
  party: PokemonState[];
  spikesLayers: number;
  reflectTurns: number;
  lightScreenTurns: number;
  safeguardTurns: number;
  mistTurns: number;
}

export interface BattleObservation {
  turn: number;
  mode: BotMode;
  weather: WeatherType;
  forceSwitch: boolean;
  botSide: SideState;
  playerSide: SideState;
  recentEvents: string[];
}

export type BotAction =
  | {
      type: "MOVE";
      moveIndex: 0 | 1 | 2 | 3;
      moveName: string;
    }
  | {
      type: "SWITCH";
      partyIndex: 0 | 1 | 2 | 3 | 4 | 5;
      species: string;
    };

export interface TrainerPokemon {
  species: string;
  level: number;
  iv: number;
  heldItem: string | null;
  moves: string[];
}

export interface TrainerData {
  id: string;
  name: string;
  party: TrainerPokemon[];
}

export interface MetaSetPrior {
  species: string;
  sets: {
    name: string;
    ability: string;
    item: string;
    nature: string;
    evs: {
      hp: number;
      atk: number;
      def: number;
      spa: number;
      spd: number;
      spe: number;
    };
    moves: string[];
    weight: number;
  }[];
}
