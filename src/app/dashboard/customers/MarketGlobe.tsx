import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { CaretRightOutlined, PauseOutlined } from "@ant-design/icons";
import { landRows } from "@/lib/customers/globe-land";
import styles from "./market-map.module.css";

type Point = { x: number; y: number };
type Vector = [number, number, number];
type Camera = { longitude: number; latitude: number };
const radians = Math.PI / 180;
const center = 220;
const radius = 211;

// Undo the flat basemap's latitude-dependent longitude scaling before projecting onto the sphere.
function toVector({ x, y }: Point): Vector {
  const latitude = (84 - y / 2.5) * radians;
  const cosLatitude = Math.cos(latitude);
  const longitude = (x - 450) / (2.45 * (0.8 + 0.2 * cosLatitude)) * radians;
  return [cosLatitude * Math.cos(longitude), cosLatitude * Math.sin(longitude), Math.sin(latitude)];
}

const land: Vector[] = [];
for (const [y, ...spans] of landRows) {
  for (let i = 0; i < spans.length; i += 2) {
    for (let x = spans[i]; x <= spans[i + 1]; x += 5) land.push(toVector({ x, y }));
  }
}

function projection({ longitude, latitude }: Camera) {
  const sinLon = Math.sin(longitude * radians), cosLon = Math.cos(longitude * radians);
  const sinLat = Math.sin(latitude * radians), cosLat = Math.cos(latitude * radians);
  return ([x, y, z]: Vector): Point | null => {
    const meridian = x * cosLon + y * sinLon;
    if (meridian * cosLat + z * sinLat <= 0) return null;
    return { x: center + radius * (y * cosLon - x * sinLon), y: center - radius * (z * cosLat - meridian * sinLat) };
  };
}

function turn(camera: Camera, dx: number, dy: number) {
  return { longitude: (camera.longitude + dx) % 360, latitude: Math.max(-89, Math.min(89, camera.latitude + dy)) };
}

export default function MarketGlobe({ markers }: {
  markers: (project: (p: Point) => Point | null) => ReactNode;
}) {
  const [camera, setCamera] = useState<Camera>({ longitude: 78, latitude: 24 });
  const [spinning, setSpinning] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; camera: Camera } | null>(null);
  const moved = useRef(false);
  const project = useMemo(() => projection(camera), [camera]);
  const path = useMemo(() => {
    const dots: string[] = [];
    for (const vector of land) {
      const p = project(vector);
      if (p) dots.push(`M${p.x.toFixed(1)} ${p.y.toFixed(1)}h.1`);
    }
    return dots.join("");
  }, [project]);
  useEffect(() => {
    if (!spinning) return;
    let frame = 0, previous = 0;
    const tick = (time: number) => {
      if (!previous) previous = time;
      if (time - previous >= 40) {
        const degrees = Math.min(time - previous, 100) * 0.009;
        setCamera(current => turn(current, degrees, 0));
        previous = time;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [spinning]);

  function move(event: PointerEvent<SVGSVGElement>) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (!moved.current && Math.hypot(dx, dy) < 4) return;
    moved.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    const speed = 130 / event.currentTarget.getBoundingClientRect().width;
    setCamera(turn(start.camera, -dx * speed, dy * speed));
  }

  return <>
    <svg className={styles.globe} viewBox="0 0 440 440" role="group" tabIndex={0}
      aria-label="客户分布地球仪，拖动或使用方向键旋转"
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        setSpinning(false);
        moved.current = false;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, camera };
      }}
      onFocus={() => setSpinning(false)}
      onDragStart={event => event.preventDefault()}
      onPointerMove={move}
      onPointerLeave={() => { if (!moved.current) drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onPointerUp={() => { drag.current = null; }}
      onClickCapture={event => {
        if (moved.current && event.detail !== 0) { event.preventDefault(); event.stopPropagation(); }
      }}
      onKeyDown={event => {
        const directions: Record<string, [number, number]> = {
          ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, 10], ArrowDown: [0, -10],
        };
        const direction = directions[event.key];
        if (direction) {
          event.preventDefault();
          setSpinning(false);
          setCamera(current => turn(current, ...direction));
        }
      }}>
      <circle cx={center} cy={center} r={radius} fill="#fafbfc" stroke="#dedfe5" />
      <path d={path} fill="none" stroke="#b1b6c0" strokeWidth="2.35" strokeLinecap="round" aria-hidden="true" />
      {markers(p => project(toVector(p)))}
    </svg>
    <button className={styles.rotate} type="button" onClick={() => setSpinning(!spinning)} aria-pressed={spinning}>
      {spinning ? <PauseOutlined aria-hidden="true" /> : <CaretRightOutlined aria-hidden="true" />} {spinning ? "暂停旋转" : "自动旋转"}
    </button>
  </>;
}
