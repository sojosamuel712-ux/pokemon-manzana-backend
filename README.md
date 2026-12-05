# Pokémon Manzana — Backend

API Express, PostgreSQL, simulador de batallas, sprites y animaciones. El frontend se mantiene en el repositorio público [pokemon-manzana](https://github.com/sojosamuel712-ux/pokemon-manzana).

## Recursos y dependencias

`models/` contiene unos 6.003 GIF (aprox. 535 MB) y se versiona con Git LFS. `public/sprites/` contiene los sprites servidos en `/sprites`. Para clonar con los recursos completos:

```bash
git lfs install
git lfs pull
npm ci
```

El backend tiene copias propias de los catálogos que necesita en `data/`; no importa archivos del repositorio frontend. `MODEL_DIRECTORY` y `SPRITE_DIRECTORY` permiten cambiar las rutas de recursos; por defecto se usan `models/` y `public/sprites/`.

## Desarrollo local

```bash
npm ci
DATABASE_URL='postgresql://usuario:contraseña@host/base?sslmode=require' JWT_SECRET=una-clave-solo-local npm start
```

La API escucha en `http://localhost:3000`. La interfaz Vite reenvía `/api`, `/models` y `/sprites` a ese servidor. `DATABASE_URL` debe apuntar a una base PostgreSQL. Para crear el primer administrador usa una base sin usuarios y ejecuta `DATABASE_URL='...' npm run admin:create -- NombreAdmin`; el comando solicita la contraseña de forma interactiva.

## Migrar datos SQLite existentes

`npm run db:migrate-sqlite` crea primero un respaldo consistente de `db/manzana.sqlite` y después importa sus registros a PostgreSQL. Usa Node.js 22.13 o superior y configura `DATABASE_URL` en el entorno local sin guardarla en Git. La base PostgreSQL de destino debe estar vacía; la importación se cancela si encuentra datos o columnas con información que el esquema nuevo no puede conservar.

Antes del corte final, detén el backend que escriba en SQLite para que no se pierdan cambios posteriores al respaldo. Ejecuta:

```bash
CONFIRM_POSTGRES_IMPORT=YES npm run db:migrate-sqlite
```

`SQLITE_SOURCE` y `SQLITE_BACKUP` permiten indicar rutas alternativas. El respaldo predeterminado queda junto al archivo SQLite y está excluido de Git.

## Despliegue

El servicio necesita Node.js 22, un proceso Node persistente y una base PostgreSQL externa (por ejemplo, Neon). Incluye los objetos Git LFS reales al instalar/desplegar. Configura:

- `NODE_ENV=production`
- `PORT`: puerto asignado por el proveedor.
- `JWT_SECRET`: secreto aleatorio de al menos 32 caracteres.
- `DATABASE_URL`: cadena de conexión PostgreSQL proporcionada por Neon. En producción, las conexiones externas usan TLS con verificación del certificado.
- `CORS_ORIGIN`: origen exacto de la interfaz Netlify, por ejemplo `https://mi-sitio.netlify.app`.
- `TRUST_PROXY_HOPS`: número exacto de proxies confiables; usa `0` si no hay ninguno.
- `MODEL_DIRECTORY` y `SPRITE_DIRECTORY`: opcionales, solo si los recursos están en rutas distintas a las predeterminadas.

Antes de habilitar el registro público, crea y prueba el primer administrador sobre la misma base persistente:

```bash
npm run admin:create -- NombreAdmin
npm start
```

Comprueba `GET /api/health`. El backend no sirve la interfaz web; Netlify sirve el build estático y la variable `VITE_API_BASE_URL` del frontend apunta a este servicio. Usa HTTPS, configura CORS para los orígenes previstos y administra los respaldos desde el proveedor PostgreSQL. La persistencia ya no depende de un disco de Render.

## Pruebas

```bash
npm test
```

GitHub Actions ejecuta las pruebas con LFS desactivado; la aplicación de producción requiere los objetos LFS completos.

## Recursos de terceros

Consulta [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) para el software y medios. Según lo reportado por el responsable, los sprites de `models/` y `public/sprites/` proceden de Pokémon Showdown. La licencia MIT del simulador no transfiere derechos sobre marcas Pokémon.
