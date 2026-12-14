"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Box, Play, Rotate3D, ShieldCheck, X } from "lucide-react";
import { track } from "@/lib/analytics";
import { offersFreeChecks } from "@/components/v4/moments/email-tier";
import { dragToFrame, framePosition, turn } from "@/lib/site/product-demo";
import { SiteCta, useSiteSession } from "./site-shell";
import styles from "./product-demo.module.css";

/** The actual viewer, recorded one turn at a time. A still is enough for first
 * paint. No 3D runtime, CAD file, event replay or outside player on the site. */
export function PartSpin({ priority = false }: { priority?: boolean }) {
  const [frame, setFrame] = useState(0);
  const [inside, setInside] = useState(false);
  const [sprite, setSprite] = useState<"still" | "loading" | "ready" | "failed">("still");
  const drag = useRef<{ x: number; y: number; start: number; pointer: number; turning: boolean } | null>(null);

  function prepare() {
    if (sprite !== "still" && sprite !== "failed") return;
    setSprite("loading");
    const preload = new window.Image();
    preload.onload = () => setSprite("ready");
    preload.onerror = () => setSprite("failed");
    preload.src = "/tour/rotation.webp";
  }
  function rotate(step: number) {
    prepare();
    setInside(false);
    setFrame(current => turn(current, step));
  }
  const resetDrag = () => { drag.current = null; };

  return (
    <figure className={styles.viewer} aria-label="3D preview of a bearing housing">
      <div className={styles.viewerHead}>
        <span><Box size={17} aria-hidden="true" /> Bearing housing</span>
        <button type="button" aria-pressed={inside} onClick={() => setInside(v => !v)}>X-ray</button>
      </div>
      <div
        className={styles.turn}
        role="slider"
        aria-label="Rotate the bearing housing"
        aria-valuemin={0}
        aria-valuemax={350}
        aria-valuenow={inside ? 0 : frame * 10}
        aria-valuetext={inside ? "X-ray view" : frame * 10 + " degrees"}
        tabIndex={0}
        onMouseEnter={prepare}
        onFocus={prepare}
        onKeyDown={e => {
          const steps: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, Home: -frame, End: 35 - frame };
          if (Object.hasOwn(steps, e.key)) {
            e.preventDefault();
            rotate(steps[e.key]);
          }
        }}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          prepare();
          drag.current = { x: e.clientX, y: e.clientY, start: frame, pointer: e.pointerId, turning: false };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          const movement = drag.current;
          if (!movement || e.pointerId !== movement.pointer) return;
          const deltaX = e.clientX - movement.x;
          const next = dragToFrame(movement.start, deltaX, e.currentTarget.clientWidth);
          if (!movement.turning) {
            if (next === movement.start || Math.abs(deltaX) <= Math.abs(e.clientY - movement.y)) return;
            movement.turning = true;
            setInside(false);
          }
          setFrame(next);
        }}
        onPointerUp={resetDrag}
        onPointerCancel={resetDrag}
        onLostPointerCapture={resetDrag}
      >
        <Image unoptimized alt="" src={inside ? "/tour/inside.webp" : "/tour/housing.webp"} width={630} height={630}
          loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} draggable={false} />
        {sprite === "ready" && !inside && (
          <span aria-hidden="true" className={styles.sprite} style={{ backgroundPosition: framePosition(frame) }} />
        )}
      </div>
      <figcaption>
        <button type="button" aria-label="Rotate left" onClick={() => rotate(-1)}><ArrowLeft size={19} /></button>
        <span>{sprite === "failed"
          ? <button type="button" onClick={prepare}>Retry rotation</button>
          : <><Rotate3D size={17} aria-hidden="true" />{inside ? "X-ray view" : "Drag to rotate"}</>}
        </span>
        <button type="button" aria-label="Rotate right" onClick={() => rotate(1)}><ArrowRight size={19} /></button>
      </figcaption>
    </figure>
  );
}

export function WatchDemo() {
  const dialog = useRef<HTMLDialogElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const started = useRef(false);
  const [failed, setFailed] = useState(false);
  const [caption, setCaption] = useState("");

  // On a narrow screen, native controls cover the words in the picture.
  // Read the same English cues below it, unless native captions are showing.
  useEffect(() => {
    const media = player.current;
    const captions = media?.textTracks[0];
    if (!media || !captions) return;
    const update = () => {
      const cue = captions.activeCues?.[0];
      const text = cue && "text" in cue && typeof cue.text === "string" ? cue.text : "";
      setCaption(captions.mode === "showing" ? "" : text);
    };
    const prepare = () => {
      if (captions.mode === "disabled") captions.mode = "hidden";
      update();
    };
    media.addEventListener("loadedmetadata", prepare);
    media.textTracks.addEventListener("change", prepare);
    captions.addEventListener("cuechange", update);
    return () => {
      media.removeEventListener("loadedmetadata", prepare);
      media.textTracks.removeEventListener("change", prepare);
      captions.removeEventListener("cuechange", update);
    };
  }, []);

  const [headline, detail] = caption.split("\n");
  return (
    <>
      <a className={styles.watch} href="#how-it-works" onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const video = player.current;
        if (!video || !dialog.current?.showModal || failed) return;
        event.preventDefault();
        dialog.current.showModal();
        void video.play().catch(() => { /* Native playback controls remain available. */ });
      }}>
        <Play aria-hidden="true" size={16} fill="currentColor" /> Watch demo
      </a>
      <dialog ref={dialog} aria-labelledby="movie-title" className={styles.dialog}
        onClose={() => player.current?.pause()}
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        <div>
          <header>
            <h2 id="movie-title">Inside ScaleCAD</h2>
            <button type="button" aria-label="Close demo" onClick={() => dialog.current?.close()}><X size={22} /></button>
          </header>
          <video ref={player} controls playsInline muted preload="none" aria-label="ScaleCAD product walkthrough"
            onPlaying={() => {
              if (!started.current) track("site_demo_started");
              started.current = true;
            }}
            onError={() => setFailed(true)} src="/tour/inside-scalecad.mp4">
            <track kind="captions" srcLang="en" label="English" src="/tour/inside-scalecad.vtt" />
          </video>
          {caption && !failed && (
            <p className={styles.caption}><strong>{headline}</strong> {detail}</p>
          )}
          {failed && <p role="alert">The video couldn’t load. The same steps are on this page.</p>}
          <div className={styles.after}>
            <a href="#how-it-works" onClick={() => dialog.current?.close()}>Explore the steps</a>
            <SiteCta className="cv-button cv-button-small" />
          </div>
        </div>
      </dialog>
    </>
  );
}

export function EntryNote() {
  const { user, passwordSignup, siteKey, freeChecks } = useSiteSession();
  if (user) return null;
  return (
    <div className={styles.note}>
      {passwordSignup || siteKey
        ? <span>{offersFreeChecks(freeChecks) ? "Free to start. " : ""}No credit card required.</span>
        : <span>Sign in with an existing account.</span>}
      <Link href="/security"><ShieldCheck aria-hidden="true" size={16} /> How your files are handled</Link>
    </div>
  );
}
