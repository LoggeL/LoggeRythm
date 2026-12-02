import type { StageKey } from "../scene";
import type { Painter } from "./common";
import { vernissage } from "./vernissage";
import { ersterTon } from "./ersterTon";
import { pigment } from "./pigment";
import { bohrkern } from "./bohrkern";
import { jahresuhr } from "./jahresuhr";
import { webteppich } from "./webteppich";
import { fries } from "./fries";
import { fluss } from "./fluss";
import { sternbild } from "./sternbild";
import { plattenregal } from "./plattenregal";
import { salon } from "./salon";
import { relief } from "./relief";
import { dieFuenf } from "./dieFuenf";
import { ohrwurm } from "./ohrwurm";
import { selbstportraet } from "./selbstportraet";
import { finissage } from "./finissage";
import { saalPainter } from "./saal";

export const PAINTERS: Record<StageKey, Painter> = {
  vernissage,
  erster_ton: ersterTon,
  pigment,
  bohrkern,
  jahresuhr,
  webteppich,
  fries,
  fluss,
  sternbild,
  plattenregal,
  salon,
  relief,
  die_fuenf: dieFuenf,
  ohrwurm,
  selbstportraet,
  finissage,
  saal_1: saalPainter("saal_1"),
  saal_2: saalPainter("saal_2"),
  saal_3: saalPainter("saal_3"),
};

export type { Painter, Hit } from "./common";
