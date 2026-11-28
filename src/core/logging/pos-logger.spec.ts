import { isSensitiveKey, REDACTED, redactText, redactValue } from './redact';
import { PosLogger } from './pos-logger';

const SECRETS = [
  '3001234567',
  '310 999 9999',
  'Cra 1 # 2-3',
  'secreta',
  '1234',
  'abc.def',
  'r1',
  'a1',
  'xyz',
  '$scrypt$x',
  'ana@correo.com',
];

describe('ocultamiento en logs', () => {
  it('oculta campos por cualquier palabra sensible del nombre', () => {
    for (const k of [
      'password',
      'passwordHash',
      'password_hash',
      'pinHash',
      'pin',
      'accessToken',
      'refresh_token',
      'Authorization',
      'set-cookie',
      'x-api-key',
      'phone',
      'customerPhone',
      'telefono',
      'dirección',
      'address',
      'email',
      'nit',
    ]) {
      expect(isSensitiveKey(k), k).toBe(true);
    }
    for (const k of [
      'orderId',
      'shipping',
      'spinner',
      'total_cop',
      'tenantId',
      'username',
      'role',
      'keyboard',
      'phonetic',
    ]) {
      expect(isSensitiveKey(k), k).toBe(false);
    }
  });

  it('oculta en objetos anidados, arreglos y cabeceras, sin tocar el original', () => {
    const original = {
      orderId: 'o1',
      totalCop: 86000,
      delivery: { customerPhone: '3001234567', address: 'Cra 1 # 2-3' },
      lines: [{ product: 'PERRO', notes: 'llamar al 310 999 9999' }],
      headers: { authorization: 'Bearer xyz', 'set-cookie': 'rt=r1' },
      user: {
        username: 'admin',
        passwordHash: '$scrypt$x',
        email: 'ana@correo.com',
      },
      accessToken: 'a1',
    };
    const out = JSON.stringify(redactValue(original));
    for (const s of SECRETS) expect(out, s).not.toContain(s);
    expect(out).toContain('o1');
    expect(out).toContain('86000');
    expect(out).toContain('PERRO');
    expect(out).toContain('admin');
    expect(original.delivery.customerPhone).toBe('3001234567');
  });

  it('limpia el texto de los mensajes: teléfonos, correos, JWT y Bearer', () => {
    expect(redactText('Cliente 3001234567 pidió')).toBe(
      `Cliente ${REDACTED} pidió`,
    );
    expect(redactText('Tel +57 300 123 4567.')).toBe(`Tel ${REDACTED}.`);
    expect(redactText('escribir a ana@correo.com')).toBe(
      `escribir a ${REDACTED}`,
    );
    expect(
      redactText('token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123'),
    ).toBe(`token ${REDACTED}`);
    expect(redactText('header Bearer abc.def-ghi')).toBe(
      `header Bearer ${REDACTED}`,
    );
  });

  it('no confunde números del negocio con teléfonos', () => {
    expect(redactText('Pedido #231 por $86.000, mesa 7, turno 18')).toBe(
      'Pedido #231 por $86.000, mesa 7, turno 18',
    );
    expect(redactText('Ventas del día: $1.234.567 (2.840.000 brutos)')).toBe(
      'Ventas del día: $1.234.567 (2.840.000 brutos)',
    );
    expect(redactText('id 0190a3b2-7c1d-7e4f-8a9b-1c2d3e4f5a6b')).toContain(
      '0190a3b2-7c1d-7e4f-8a9b-1c2d3e4f5a6b',
    );
  });

  it('tolera referencias circulares', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a['self'] = a;
    expect(redactValue(a)).toEqual({ name: 'a', self: '[Circular]' });
  });

  it('el logger real no escribe ningún dato sensible (JSON y texto)', () => {
    const chunks: string[] = [];
    const spy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        chunks.push(String(chunk));
        return true;
      });
    try {
      for (const json of [true, false]) {
        const logger = new PosLogger({ json, colors: false });
        logger.setContext('Prueba');
        logger.log('Domicilio para 3001234567', {
          phone: '3001234567',
          address: 'Cra 1 # 2-3',
          password: 'secreta',
          pin: '1234',
          token: 'abc.def',
          refreshToken: 'r1',
          accessToken: 'a1',
          headers: { Authorization: 'Bearer xyz' },
          passwordHash: '$scrypt$x',
          email: 'ana@correo.com',
        });
      }
    } finally {
      spy.mockRestore();
    }
    const out = chunks.join('');
    expect(out).toContain('Domicilio para');
    for (const s of SECRETS) expect(out, s).not.toContain(s);
  });
});
