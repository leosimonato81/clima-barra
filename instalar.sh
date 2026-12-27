#!/usr/bin/env bash
# Instalador da extensão "Clima na Barra" para GNOME (Ubuntu 23.10+ / GNOME 45+)
set -e

UUID="clima-barra@gtyba"
SRC="$(cd "$(dirname "$0")" && pwd)/$UUID"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

command -v python3 >/dev/null || { echo "Erro: precisa do python3."; exit 1; }

ver=$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -1)
if [ -z "$ver" ] || [ "$ver" -lt 45 ]; then
    echo "Aviso: GNOME Shell ${ver:-?} detectado. A extensão precisa do GNOME 45 ou mais novo."
fi

# Ao atualizar, a localização e as cidades lembradas são mantidas.
MANTER=
CIDADE=
if [ -f "$DEST/config.json" ]; then
    MANTER=1
else
    read -rp "Cidade fixa (Enter = detectar automaticamente pela internet): " CIDADE
fi

if [ -z "$CIDADE" ]; then
    CONFIG='{"mode": "auto"}'
else
    CONFIG=$(CIDADE="$CIDADE" python3 - <<'EOF'
import json, os, sys, urllib.parse, urllib.request
q = urllib.parse.quote(os.environ["CIDADE"])
url = f"https://geocoding-api.open-meteo.com/v1/search?name={q}&count=8&language=pt&format=json"
res = json.load(urllib.request.urlopen(url, timeout=15)).get("results") or []
if not res:
    print("Cidade não encontrada.", file=sys.stderr); sys.exit(1)
for i, r in enumerate(res, 1):
    print(f"  {i}) {r['name']} - {r.get('admin1','')}, {r.get('country','')}", file=sys.stderr)
esc = 1
if len(res) > 1:
    sys.stderr.write("Escolha o número [1]: "); sys.stderr.flush()
    s = open("/dev/tty").readline().strip()
    esc = int(s) if s.isdigit() and 1 <= int(s) <= len(res) else 1
r = res[esc - 1]
nome = r["name"] + (f", {r['admin1']}" if r.get("admin1") else "")
print(json.dumps({"mode": "fixed", "city": nome, "latitude": r["latitude"], "longitude": r["longitude"],
                  "timezone": r.get("timezone", "auto")},
                 ensure_ascii=False, indent=2))
EOF
)
fi

mkdir -p "$DEST"
cp "$SRC"/metadata.json "$SRC"/extension.js "$SRC"/stylesheet.css "$DEST"/
[ -n "$MANTER" ] || echo "$CONFIG" > "$DEST/config.json"

# Ativa a extensão
python3 - "$UUID" <<'EOF'
import ast, subprocess, sys
uuid = sys.argv[1]
cur = subprocess.check_output(["gsettings", "get", "org.gnome.shell", "enabled-extensions"]).decode().strip()
lst = ast.literal_eval(cur.replace("@as ", ""))
if uuid not in lst:
    lst.append(uuid)
    subprocess.check_call(["gsettings", "set", "org.gnome.shell", "enabled-extensions", str(lst)])
EOF
gsettings set org.gnome.shell disable-user-extensions false

echo
echo "Instalado!"
if [ -n "$MANTER" ]; then
    echo "Atualização: sua configuração de localização foi mantida."
elif [ "$CONFIG" = '{"mode": "auto"}' ]; then
    echo "Localização: automática (detectada pela internet; atualiza ao viajar)."
else
    echo "Cidade fixa configurada:"
    echo "$CONFIG"
fi
echo
echo ">> Encerre a sessão e entre de novo para a extensão aparecer na barra."
echo "   (Para trocar de cidade depois, clique no clima e abra Localização.)"
