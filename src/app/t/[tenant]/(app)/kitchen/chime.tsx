"use client";

import { useEffect, useRef, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Plays a short chime when a ticket id appears that this screen has not seen.
 * Browsers only allow sound after a tap, so it starts switched off.
 */
export function NewTicketChime({ ids }: { ids: string[] }) {
  const [on, setOn] = useState(false);
  const seen = useRef<Set<string> | null>(null);
  const audio = useRef<AudioContext | null>(null);

  useEffect(() => {
    const prev = seen.current;
    seen.current = new Set(ids);
    if (!prev || !on || !audio.current) return;
    if (!ids.some((id) => !prev.has(id))) return;
    const ctx = audio.current;
    [0, 0.18].forEach((delay, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = i === 0 ? 880 : 1320;
      gain.gain.setValueAtTime(0.25, ctx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + delay);
      osc.stop(ctx.currentTime + delay + 0.3);
    });
  }, [ids, on]);

  return (
    <Button size="sm" variant={on ? "secondary" : "outline"} aria-pressed={on}
      onClick={() => {
        if (!audio.current) audio.current = new AudioContext();
        void audio.current.resume();
        setOn((v) => !v);
      }}>
      {on ? <Bell /> : <BellOff />}{on ? "Sound on" : "Sound off"}
    </Button>
  );
}
