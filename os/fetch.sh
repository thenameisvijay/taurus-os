# For modules: `fetch CHECKSUM URL DIRECTORY` downloads a file and refuses it unless it is the expected one.
fetch() {
  local file="$3/$(basename "$2")"
  curl -fsSL --retry 3 -o "$file" "$2"
  echo "$1  $file" | sha256sum -c --quiet
}
# `unpack_wheels DOWNLOADS TARGET` installs Python packages for one program only, replacing older ones.
unpack_wheels() {
  rm -rf "$2.new"; mkdir -p "$2.new"
  for wheel in "$1"/*.whl; do python3 -I -m zipfile -e "$wheel" "$2.new"; done
  # Compiled now: programs cannot write here, so they would otherwise compile everything at every start.
  python3 -I -m compileall -q -j 0 -s "$2.new" -p "$2" "$2.new" || true
  rm -rf "$2"; mv "$2.new" "$2"
  chmod -R u=rwX,go=rX "$2"
}
