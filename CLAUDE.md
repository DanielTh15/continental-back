@AGENTS.md

## Reglas del equipo

- **Responde siempre en español**: reportes, mensajes de commit, comentarios del código y textos que ve la persona.
- **Cada tarea arranca desde `main` actualizado**: `git switch main && git pull`, y después una rama nueva para la tarea (`git switch -c <tarea>`). No se trabaja sobre ramas viejas ni se une a `main` sin revisión.
- **Node 26** (`nvm use 26.13.1`): con Node 20 las pruebas fallan (faltan `Temporal` y `Map.groupBy`).
- `npm run check` en verde antes de cada commit. Las migraciones se prueban en `pos_test`; nunca se cambian datos de `pos_dev` sin respaldo (`pg_dump`).
- Las fases del plan (`PLAN.md`) avanzan solo con aprobación; lo que se adelante o quede pendiente se anota en `PLAN.md`.
