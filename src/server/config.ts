export interface Config {
  databaseUrl: string;
  apiKey: string;
  port: number;
  /** Cantidad de proxies delante del servidor (Render: 1). 0 = ninguno. */
  trustProxy: number;
}

type Entorno = Record<string, string | undefined>;

function requerida(env: Entorno, nombre: string): string {
  const valor = env[nombre]?.trim();
  if (!valor) throw new Error(`Falta la variable de entorno ${nombre}`);
  return valor;
}

export function cargarConfig(env: Entorno = process.env): Config {
  return {
    databaseUrl: requerida(env, 'DATABASE_URL'),
    apiKey: requerida(env, 'API_KEY'),
    port: Number(env.PORT ?? 3000),
    trustProxy: Number(env.TRUST_PROXY ?? 0),
  };
}
