#!/usr/bin/env bash
# Linux / macOS: let phones on your local network reach the dev server (and optionally the simulator).
# Only needed if you do NOT use `npm run phone` (adb reverse needs no firewall changes).
#
#   ./scripts/lan-access.sh enable [--sim]    # allow 5186 (and 8399 with --sim) from the local subnet only
#   ./scripts/lan-access.sh status
#   ./scripts/lan-access.sh disable           # remove what enable added
#
# Linux: supports ufw and firewalld (uses sudo). If neither is active there is nothing to open.
# macOS: the built-in firewall is per-application; this allows `node` and prints how to undo it.
set -euo pipefail
ACTION="${1:-status}"; shift || true
APP_PORT="${APP_PORT:-5186}"; SIM_PORT="${SIM_PORT:-8399}"; SIM=0
for a in "$@"; do [ "$a" = "--sim" ] && SIM=1; done
PORTS=("$APP_PORT"); [ "$SIM" = 1 ] && PORTS+=("$SIM_PORT")
TAG="Go2 Pocket dev"

subnet() {
  if command -v ip >/dev/null 2>&1; then ip -4 route | awk '/proto kernel/ && /scope link/ {print $1; exit}'
  else echo "192.168.0.0/16"; fi
}
show_ips() { (hostname -I 2>/dev/null || ipconfig getifaddr en0 2>/dev/null || true) | tr ' ' '\n' | sed '/^$/d;s/^/  this computer: /'; }

case "$(uname -s)" in
Linux)
  SUB="$(subnet)"
  if command -v ufw >/dev/null 2>&1 && sudo ufw status | grep -q "Status: active"; then
    case "$ACTION" in
      enable)  for p in "${PORTS[@]}"; do sudo ufw allow from "$SUB" to any port "$p" proto tcp comment "$TAG"; done; show_ips
               echo "Start the app with: npm run dev:lan  (undo: $0 disable)";;
      disable) for p in 5186 8399; do sudo ufw delete allow from "$SUB" to any port "$p" proto tcp 2>/dev/null || true; done; echo "ufw rules removed.";;
      status)  sudo ufw status numbered | grep -E "$TAG|5186|8399" || echo "No Go2 Pocket dev rules in ufw.";;
    esac
  elif command -v firewall-cmd >/dev/null 2>&1 && sudo firewall-cmd --state 2>/dev/null | grep -q running; then
    case "$ACTION" in
      enable)  for p in "${PORTS[@]}"; do sudo firewall-cmd --add-port="$p"/tcp >/dev/null; done; show_ips
               echo "Opened for this session only (not permanent). Undo: $0 disable";;
      disable) for p in 5186 8399; do sudo firewall-cmd --remove-port="$p"/tcp >/dev/null 2>&1 || true; done; echo "firewalld ports closed.";;
      status)  sudo firewall-cmd --list-ports;;
    esac
  else
    echo "No active ufw/firewalld firewall found: nothing blocks the ports."; show_ips
  fi;;
Darwin)
  NODE="$(command -v node)"; FW=/usr/libexec/ApplicationFirewall/socketfilterfw
  case "$ACTION" in
    enable)  sudo "$FW" --add "$NODE" >/dev/null; sudo "$FW" --unblockapp "$NODE" >/dev/null
             echo "Allowed incoming connections for $NODE (macOS firewalls apps, not ports)."; show_ips
             echo "Start the app with: npm run dev:lan  (undo: $0 disable)";;
    disable) sudo "$FW" --remove "$NODE" >/dev/null && echo "Removed the firewall exception for $NODE.";;
    status)  sudo "$FW" --getglobalstate; sudo "$FW" --listapps | grep -A1 "$NODE" || echo "No exception for node.";;
  esac;;
*) echo "Unsupported OS. On Windows use scripts/lan-access.ps1"; exit 1;;
esac
