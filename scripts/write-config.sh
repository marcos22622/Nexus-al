#!/usr/bin/env sh
# Genera frontend/config.js a partir de variables de entorno (Netlify / GitHub Actions).
# Solo datos PÚBLICOS: URL del proyecto y anon key. Nunca la service_role.
set -e
if [ -z "$SUPABASE_URL" ] || [ -z "$SUPABASE_ANON_KEY" ]; then
  echo "SUPABASE_URL / SUPABASE_ANON_KEY no definidas: la app mostrará la pantalla de configuración." >&2
  exit 0
fi
cat > "$(dirname "$0")/../frontend/config.js" <<CFG
window.NEXUS_CONFIG = { SUPABASE_URL: "${SUPABASE_URL}", SUPABASE_ANON_KEY: "${SUPABASE_ANON_KEY}" };
CFG
echo "frontend/config.js generado."
