/**
 * Une cada archivo de `marca/fotos` con su producto por el NOMBRE del archivo, sin importar tildes,
 * mayúsculas, guiones o la extensión. Si el nombre se repite en dos categorías ("Sencillo" está en
 * Perros y en Maicitos), el archivo debe llevar también la categoría: "perro-sencillo.jpg",
 * "Maicitos sencillo.png" o "sencillo perros.webp" sirven.
 */
export interface MatchProduct {
  id: string;
  name: string;
  category: string;
}

export type MatchResult =
  | { file: string; status: 'ok'; product: MatchProduct }
  | { file: string; status: 'ambiguous'; candidates: MatchProduct[] }
  | { file: string; status: 'unmatched' };

export const PHOTO_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const;

export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Formas de una categoría en singular: "perros" → "perro", "patacones" → "patacon", "carnes" → "carne". */
function categoryForms(category: string): string[] {
  const words = normalize(category).split(' ');
  const variants = (w: string) => {
    const out = new Set([w]);
    if (w.endsWith('es')) out.add(w.slice(0, -2));
    if (w.endsWith('s')) out.add(w.slice(0, -1));
    return [...out];
  };
  let forms = [''];
  for (const w of words)
    forms = forms.flatMap((f) => variants(w).map((v) => (f ? `${f} ${v}` : v)));
  return [...new Set(forms)];
}

/** Nombre del archivo sin carpeta ni extensión, normalizado. */
export function fileKey(file: string): string {
  const base = file.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  return normalize(base);
}

export function matchPhotos(
  files: string[],
  products: MatchProduct[],
): MatchResult[] {
  const index = new Map<string, MatchProduct[]>();
  const add = (key: string, p: MatchProduct) => {
    const list = index.get(key) ?? [];
    if (!list.includes(p)) list.push(p);
    index.set(key, list);
  };
  for (const p of products) {
    const name = normalize(p.name);
    add(name, p);
    for (const c of categoryForms(p.category)) {
      add(`${c} ${name}`, p);
      add(`${name} ${c}`, p);
    }
  }
  return files.map((file) => {
    const found = index.get(fileKey(file)) ?? [];
    if (found.length === 1)
      return { file, status: 'ok', product: found[0]! } as const;
    if (found.length > 1)
      return { file, status: 'ambiguous', candidates: found } as const;
    return { file, status: 'unmatched' } as const;
  });
}
