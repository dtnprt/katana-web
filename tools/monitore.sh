#!/bin/sh
# Virtual stereo sink "Monitore" -> Scarlett outputs 1/2, made the default output. The desktop volume
# then only moves the monitors; the Scarlett itself stays at 100 % so out 4 (reamp box) keeps its level.
# Not persistent: run again after a reboot / PipeWire restart.
SC=alsa_output.usb-Focusrite_Scarlett_8i6_USB_F8AT5VH2510C43-00.pro-output-0
pgrep -f "pw-loopback --name monitore" >/dev/null || {
  pw-loopback --name monitore --channels 2 \
    --capture-props="media.class=Audio/Sink node.name=monitore node.description=Monitore audio.position=[FL FR]" \
    --playback-props="node.name=monitore.out target.object=$SC node.dont-reconnect=true stream.dont-remix=true audio.position=[AUX0 AUX1] node.passive=true" \
    >/dev/null 2>&1 &
  sleep 1.5
}
pactl set-sink-volume "$SC" 100% 100% 100% 100% 100% 100%
pactl set-default-sink monitore
