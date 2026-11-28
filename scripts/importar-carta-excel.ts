/**
 * Convierte db/seeds/carta/carta-original.xlsx en db/seeds/carta/carta.json (versionado en git).
 * Uso: npm run carta:importar
 * Si el Excel cambia de forma, falla con un mensaje claro en vez de inventar.
 */
import { writeFileSync } from 'node:fs';
import { countCarta } from '../db/seeds/carta/parse-excel';
import { CARTA_JSON, readCartaFromExcel } from '../db/seeds/carta/load-carta';

readCartaFromExcel()
  .then((carta) => {
    writeFileSync(CARTA_JSON, `${JSON.stringify(carta, null, 2)}\n`, 'utf8');
    const n = countCarta(carta);
    console.log(
      `carta.json: ${n.categories} categorías, ${n.products} productos, ${n.variants} variantes, ${n.addons} adicionales ` +
        `(omitidas ${carta.skippedAddonDrinks.length} bebidas de ADICIONALES: ${carta.skippedAddonDrinks.join(', ')})`,
    );
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
