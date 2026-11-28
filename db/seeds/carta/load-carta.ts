import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Workbook } from 'exceljs';
import { type Carta, parseCarta } from './parse-excel';

export const CARTA_XLSX = resolve(__dirname, 'carta-original.xlsx');
export const CARTA_JSON = resolve(__dirname, 'carta.json');

export interface CartaFile extends Carta {
  generatedFrom: { file: string; sha256: string };
}

export async function readCartaFromExcel(
  path = CARTA_XLSX,
): Promise<CartaFile> {
  const bytes = readFileSync(path);
  const workbook = new Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  const ws = workbook.worksheets[0];
  if (!ws) throw new Error('El Excel de la carta no tiene hojas');
  return {
    generatedFrom: {
      file: 'carta-original.xlsx',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
    ...parseCarta(ws),
  };
}

/** La carta ya convertida (versionada en git y revisable). La semilla carga esta. */
export function readCartaJson(path = CARTA_JSON): CartaFile {
  return JSON.parse(readFileSync(path, 'utf8')) as CartaFile;
}
