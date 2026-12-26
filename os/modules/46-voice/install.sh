# Voice: the wake word, understanding speech, and speaking. All of it runs on this device.
. "$TAURUS_SRC/os/fetch.sh"
apt-get update
apt-get install -y --no-install-recommends python3-numpy espeak-ng bzip2 curl ca-certificates   # espeak-ng: how a chosen wake word sounds

version=$(sha256sum install.sh | cut -c1-16)   # Any change to this file fetches everything afresh.
if [ "$(cat /usr/share/taurus/voice/version 2>/dev/null)" != "$version" ]; then
  get=$(mktemp -d /var/tmp/taurus-voice.XXXXXX)
  trap 'rm -rf "$get"' EXIT
  # sherpa-onnx (Apache-2.0) runs all three models. 1.13 is the last series that includes pronunciation.
  fetch 916ec38242e779ee3a99f7b161bd1bf3b02a7fad34cb073d091021c0469e0b58 https://files.pythonhosted.org/packages/13/e3/115476caa9f80cd5f55e4e7b777a6c2d01a133d10f8fae574ba869fc48c3/sherpa_onnx-1.13.8-cp313-cp313-manylinux2014_aarch64.manylinux_2_17_aarch64.whl "$get"
  fetch a51a03d55c376c32e15dd63ea852236042ba91a5cd73e253bbf7cf21f6582ba9 https://files.pythonhosted.org/packages/9c/72/02227b14cd3fb3d504a8814ad144ed321a53331948c893821e02f4abb1d7/sherpa_onnx_core-1.13.8-py3-none-manylinux2014_aarch64.whl "$get"
  unpack_wheels "$get" /usr/lib/taurus/voice

  from=https://github.com/k2-fsa/sherpa-onnx/releases/download
  fetch 68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6 $from/kws-models/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20.tar.bz2 "$get"
  fetch 43232c1d13013d37317163baec3135bd771a186a4356f28c889bab453bb0e891 $from/asr-models/sherpa-onnx-moonshine-base-en-quantized-2026-02-27.tar.bz2 "$get"
  fetch c36d490aff5ab924ca6c7aeec4d8f6bd3d22db6fa17611b9c5b17eae58ac3a20 $from/asr-models/silero_vad.int8.onnx "$get"
  # Kokoro (Apache-2.0) speaks with every voice offered.
  fetch c9f0dd393615805b0bab050c340834d5e684e732aec91c0e860cd30e982c08bd $from/tts-models/kokoro-int8-en-v0_19.tar.bz2 "$get"
  for a in "$get"/*.tar.bz2; do tar -xjf "$a" --no-same-owner -C "$get"; done

  out=/usr/share/taurus/voice
  rm -rf "$out"; mkdir -p "$out/wake" "$out/hear" "$out/speak"
  k="$get/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20"
  cp "$k/tokens.txt" "$out/wake/"
  cp "$k/encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx" "$out/wake/encoder.onnx"
  cp "$k/decoder-epoch-13-avg-2-chunk-16-left-64.onnx" "$out/wake/decoder.onnx"
  cp "$k/joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx" "$out/wake/joiner.onnx"
  h="$get/sherpa-onnx-moonshine-base-en-quantized-2026-02-27"
  cp "$h/tokens.txt" "$h/LICENSE" "$out/hear/"
  cp "$h/encoder_model.ort" "$out/hear/encoder.ort"; cp "$h/decoder_model_merged.ort" "$out/hear/decoder.ort"
  cp "$get/silero_vad.int8.onnx" "$out/vad.onnx"
  d="$get/kokoro-int8-en-v0_19"
  cp "$d/model.int8.onnx" "$out/speak/model.onnx"
  cp -r "$d/voices.bin" "$d/tokens.txt" "$d/LICENSE" "$d/espeak-ng-data" "$out/speak/"
  chown -R root:root "$out" /usr/lib/taurus/voice; chmod -R u=rwX,go=rX "$out"
  echo "$version" > "$out/version"
fi
install -m 755 "$TAURUS_SRC/voice/taurus-voice" /usr/bin/taurus-voice
