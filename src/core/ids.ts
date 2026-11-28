import { v7 } from 'uuid';

/** Ids uuid v7: ordenados en el tiempo (índices más compactos y orden natural de creación). */
export const newId = (): string => v7();
