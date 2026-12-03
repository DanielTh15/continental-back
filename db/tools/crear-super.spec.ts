import { claveTemporal, crearSuper } from './crear-super';

describe('crear super administrador', () => {
  it('la clave temporal tiene 12 caracteres, letras y números, sin caracteres confusos', () => {
    for (let i = 0; i < 50; i++) {
      const c = claveTemporal();
      expect(c).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{12}$/);
      expect(c).toMatch(/[a-zA-Z]/);
      expect(c).toMatch(/\d/);
    }
  });

  it('rechaza un usuario o un nombre inválido antes de tocar la base', async () => {
    const url = 'postgresql://x:y@127.0.0.1:1/nada';
    await expect(
      crearSuper(url, 'Cristian Doria', 'Cristian Doria', 'x'),
    ).rejects.toThrow(/Usuario inválido/);
    await expect(crearSuper(url, 'cristian', ' ', 'x')).rejects.toThrow(
      /nombre/,
    );
  });
});
