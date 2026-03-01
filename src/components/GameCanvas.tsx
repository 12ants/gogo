/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

import React, { useEffect, useRef, useState, useMemo } from 'react';
import { socket } from '../services/socket';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { PerspectiveCamera, Environment, Text, OrbitControls, Instances, Instance } from '@react-three/drei';
import * as THREE from 'three';
import { Player, Package } from '../types';

const PackageMesh = ({ pkg }: { pkg: Package }) => {
  const isPickedUp = pkg.status === 'picked_up';
  if (isPickedUp) return null;

  return (
    <group position={[pkg.x, 2, pkg.y]}>
      <mesh castShadow receiveShadow>
        <boxGeometry args={[3, 3, 3]} />
        <meshStandardMaterial color="#f59e0b" emissive="#f59e0b" emissiveIntensity={0.5} />
      </mesh>
      <pointLight distance={10} intensity={2} color="#f59e0b" />
      <Text position={[0, 4, 0]} fontSize={3} color="white" anchorX="center" anchorY="middle">
        ${pkg.value}
      </Text>
    </group>
  );
};

const DeliveryZone = ({ x, y }: { x: number, y: number }) => {
    return (
        <group position={[x, 0.1, y]}>
            <mesh rotation={[-Math.PI / 2, 0, 0]}>
                <ringGeometry args={[8, 10, 32]} />
                <meshBasicMaterial color="#10b981" transparent opacity={0.6} />
            </mesh>
            <pointLight distance={15} intensity={2} color="#10b981" />
             <Text position={[0, 5, 0]} fontSize={3} color="#10b981" anchorX="center" anchorY="middle">
                DROP OFF
            </Text>
        </group>
    );
};

const TRACK_WIDTH = 1200;
const TRACK_HEIGHT = 850;

// Car physics constants
const ACCELERATION = 0.08; // Snappier acceleration
const MAX_SPEED = 2.8; // Faster top speed
const NITRO_SPEED = 4.5;
const NITRO_ACCEL = 0.15;
const FRICTION = 0.98; // Less friction for better coasting
const TURN_SPEED = 0.04; // Sharper turning
const DRIFT_FACTOR = 0.96; // Maintain more speed in drift
const GRAVITY = 0.2; // Heavier gravity for punchier jumps
const JUMP_FORCE = 0.8; // Higher jumps

// Ramps
const RAMPS = [
    // Top Straight
    { x: 300, y: 800, angle: 0, length: 30, width: 20, height: 6 },
    { x: 600, y: 800, angle: 0, length: 30, width: 20, height: 6 },
    { x: 900, y: 800, angle: 0, length: 30, width: 20, height: 6 },
    
    // Right Straight
    { x: 1200, y: 550, angle: -Math.PI/2, length: 30, width: 20, height: 6 },
    { x: 1200, y: 350, angle: -Math.PI/2, length: 30, width: 20, height: 6 },
    
    // Diagonal Up
    { x: 750, y: 400, angle: Math.PI * 0.8, length: 30, width: 20, height: 6 },
    
    // Diagonal Down
    { x: 300, y: 400, angle: Math.PI * 1.25, length: 30, width: 20, height: 6 },
    
    // Bottom Left
    { x: 100, y: 300, angle: Math.PI, length: 30, width: 20, height: 6 }
];

// Track Geometry
const TRACK_RADIUS = 60; // Wider track
const TRACK_SEGMENTS = [
    // Top Straight
    { start: {x: 200, y: 800}, end: {x: 1000, y: 800}, angle: 0 },
    // Top Right Turn
    { start: {x: 1000, y: 800}, end: {x: 1200, y: 600}, angle: -Math.PI/4 },
    // Right Straight
    { start: {x: 1200, y: 600}, end: {x: 1200, y: 300}, angle: -Math.PI/2 },
    // Bottom Right Turn (Sharp)
    { start: {x: 1200, y: 300}, end: {x: 900, y: 300}, angle: Math.PI },
    // Diagonal Up
    { start: {x: 900, y: 300}, end: {x: 600, y: 500}, angle: Math.PI * 0.8 }, // Approx
    // Middle Turn
    { start: {x: 600, y: 500}, end: {x: 400, y: 500}, angle: Math.PI },
    // Diagonal Down
    { start: {x: 400, y: 500}, end: {x: 200, y: 300}, angle: Math.PI * 1.25 },
    // Bottom Left Straight
    { start: {x: 200, y: 300}, end: {x: 0, y: 300}, angle: Math.PI },
    // Final Climb
    { start: {x: 0, y: 300}, end: {x: 200, y: 800}, angle: Math.PI * 0.4 }
];

// Math helpers for collision
function getClosestPointOnSegment(p: {x: number, y: number}, v: {x: number, y: number}, w: {x: number, y: number}) {
  const l2 = (v.x - w.x)**2 + (v.y - w.y)**2;
  if (l2 === 0) return v;
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return { x: v.x + t * (w.x - v.x), y: v.y + t * (w.y - v.y) };
}

function distToSegmentSquared(p: {x: number, y: number}, v: {x: number, y: number}, w: {x: number, y: number}) {
  const l2 = (v.x - w.x)**2 + (v.y - w.y)**2;
  if (l2 === 0) return (p.x - v.x)**2 + (p.y - v.y)**2;
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return (p.x - (v.x + t * (w.x - v.x)))**2 + (p.y - (v.y + t * (w.y - v.y)))**2;
}

function distToSegment(p: {x: number, y: number}, v: {x: number, y: number}, w: {x: number, y: number}) {
  return Math.sqrt(distToSegmentSquared(p, v, w));
}

const isPointOnTrackMath = (x: number, y: number, buffer: number = 0): boolean => {
  const p = {x, y};
  let minDist = Infinity;
  
  for (const seg of TRACK_SEGMENTS) {
    const d = distToSegment(p, seg.start, seg.end);
    if (d < minDist) minDist = d;
  }

  return minDist <= (TRACK_RADIUS + buffer);
};

// 3D Components
const CarModel = ({ color, isLocal, drifting }: { color: string, isLocal?: boolean, drifting?: boolean }) => {
  const chassisRef = useRef<THREE.Group>(null);

  useFrame((state) => {
      if (chassisRef.current) {
          const time = state.clock.elapsedTime;
          // Idle/Engine vibration
          chassisRef.current.position.y = Math.sin(time * 40) * 0.01;
          
          // Drift Shake/Roll
          if (drifting) {
              // Violent shake when drifting
              chassisRef.current.rotation.z = Math.sin(time * 30) * 0.08; 
              chassisRef.current.rotation.x = Math.cos(time * 25) * 0.02;
          } else {
              // Return to neutral
              chassisRef.current.rotation.z = THREE.MathUtils.lerp(chassisRef.current.rotation.z, 0, 0.1);
              chassisRef.current.rotation.x = THREE.MathUtils.lerp(chassisRef.current.rotation.x, 0, 0.1);
          }
      }
  });

  return (
    <group scale={[2, 2, 2]}>
      <group ref={chassisRef}>
        {/* Body */}
        <mesh position={[0, 0.5, 0]} castShadow receiveShadow>
            <boxGeometry args={[2, 1, 4]} />
            <meshStandardMaterial color={color} metalness={0.6} roughness={0.4} />
        </mesh>
        {/* Cabin */}
        <mesh position={[0, 1.2, -0.5]} castShadow>
            <boxGeometry args={[1.8, 0.8, 2]} />
            <meshStandardMaterial color="#333" />
        </mesh>
        {/* Headlights */}
        <mesh position={[0.6, 0.6, 2.05]}>
            <boxGeometry args={[0.5, 0.2, 0.1]} />
            <meshStandardMaterial color="yellow" emissive="yellow" emissiveIntensity={2} />
        </mesh>
        <mesh position={[-0.6, 0.6, 2.05]}>
            <boxGeometry args={[0.5, 0.2, 0.1]} />
            <meshStandardMaterial color="yellow" emissive="yellow" emissiveIntensity={2} />
        </mesh>
        {/* Taillights */}
        <mesh position={[0.6, 0.6, -2.05]}>
            <boxGeometry args={[0.5, 0.2, 0.1]} />
            <meshStandardMaterial color="red" emissive="red" emissiveIntensity={1} />
        </mesh>
        <mesh position={[-0.6, 0.6, -2.05]}>
            <boxGeometry args={[0.5, 0.2, 0.1]} />
            <meshStandardMaterial color="red" emissive="red" emissiveIntensity={1} />
        </mesh>
      </group>

      {/* Wheels (Independent of chassis tilt) */}
      <mesh position={[1.1, 0.4, 1.2]} rotation={[0, 0, Math.PI/2]}>
        <cylinderGeometry args={[0.4, 0.4, 0.4, 16]} />
        <meshStandardMaterial color="black" />
      </mesh>
      <mesh position={[-1.1, 0.4, 1.2]} rotation={[0, 0, Math.PI/2]}>
        <cylinderGeometry args={[0.4, 0.4, 0.4, 16]} />
        <meshStandardMaterial color="black" />
      </mesh>
      <mesh position={[1.1, 0.4, -1.2]} rotation={[0, 0, Math.PI/2]}>
        <cylinderGeometry args={[0.4, 0.4, 0.4, 16]} />
        <meshStandardMaterial color="black" />
      </mesh>
      <mesh position={[-1.1, 0.4, -1.2]} rotation={[0, 0, Math.PI/2]}>
        <cylinderGeometry args={[0.4, 0.4, 0.4, 16]} />
        <meshStandardMaterial color="black" />
      </mesh>
      
      {/* Drift Smoke Particles (Simple visual representation attached to car) */}
      {drifting && (
        <>
          <mesh position={[1.2, 0.2, -1.5]}>
             <sphereGeometry args={[0.3, 8, 8]} />
             <meshBasicMaterial color="#aaa" transparent opacity={0.6} />
          </mesh>
          <mesh position={[-1.2, 0.2, -1.5]}>
             <sphereGeometry args={[0.3, 8, 8]} />
             <meshBasicMaterial color="#aaa" transparent opacity={0.6} />
          </mesh>
        </>
      )}

      {isLocal && (
        <pointLight position={[0, 2, 4]} intensity={10} distance={20} color="white" />
      )}
    </group>
  );
};

// Instanced Trees
const TreeInstances = ({ data }: { data: { pos: [number, number, number], scale: number }[] }) => {
  return (
    <group>
      {/* Trunks */}
      <Instances range={data.length} castShadow receiveShadow>
        <cylinderGeometry args={[0.6, 0.8, 6, 8]} />
        <meshStandardMaterial color="#4d2926" />
        {data.map((item, i) => (
          <Instance key={i} position={[item.pos[0], 3, item.pos[2]]} scale={item.scale} />
        ))}
      </Instances>
      {/* Leaves Bottom */}
      <Instances range={data.length} castShadow receiveShadow>
        <coneGeometry args={[4, 10, 8]} />
        <meshStandardMaterial color="#2d5a27" />
        {data.map((item, i) => (
          <Instance key={i} position={[item.pos[0], 9 * item.scale, item.pos[2]]} scale={item.scale} />
        ))}
      </Instances>
      {/* Leaves Top */}
      <Instances range={data.length} castShadow receiveShadow>
        <coneGeometry args={[3, 7, 8]} />
        <meshStandardMaterial color="#3a7532" />
        {data.map((item, i) => (
          <Instance key={i} position={[item.pos[0], 13 * item.scale, item.pos[2]]} scale={item.scale} />
        ))}
      </Instances>
    </group>
  );
};

// Instanced Rocks
const RockInstances = ({ data }: { data: { pos: [number, number, number], scale: number }[] }) => {
  return (
    <Instances range={data.length} castShadow receiveShadow>
      <dodecahedronGeometry args={[1.5, 0]} />
      <meshStandardMaterial color="#666" roughness={0.9} />
      {data.map((item, i) => (
        <Instance key={i} position={item.pos} scale={item.scale} />
      ))}
    </Instances>
  );
};

const Ramp = ({ x, y, angle, length, width, height }: { x: number, y: number, angle: number, length: number, width: number, height: number }) => {
    const shape = useMemo(() => {
        const s = new THREE.Shape();
        s.moveTo(0, 0);
        s.lineTo(length, 0);
        s.lineTo(length, height);
        s.lineTo(0, 0);
        return s;
    }, [length, height]);

    return (
        <group position={[x, 0, y]} rotation={[0, -angle, 0]}>
            {/* Wedge Shape */}
            <mesh position={[0, 0, -width / 2]} castShadow receiveShadow>
                <extrudeGeometry args={[shape, { depth: width, bevelEnabled: false }]} />
                <meshStandardMaterial color="#555" roughness={0.8} />
            </mesh>
            
             {/* Arrows on ramp */}
            <mesh position={[length/2, height/2 + 0.1, 0]} rotation={[0, 0, Math.atan2(height, length)]}>
                <group rotation={[-Math.PI/2, 0, 0]}>
                    <planeGeometry args={[length * 0.8, width * 0.6]} />
                    <meshBasicMaterial color="yellow" transparent opacity={0.3} side={THREE.DoubleSide} />
                    {/* Chevron pattern */}
                    <Text position={[0, 0, 0.1]} rotation={[0, 0, -Math.PI/2]} fontSize={10} color="orange" fillOpacity={0.5}>
                        {">>>"}
                    </Text>
                </group>
            </mesh>
        </group>
    );
};

const TrackMesh = () => {
  const segments = useMemo(() => {
    return TRACK_SEGMENTS.map((seg, i) => {
      const dx = seg.end.x - seg.start.x;
      const dy = seg.end.y - seg.start.y;
      const length = Math.sqrt(dx * dx + dy * dy);
      const angle = Math.atan2(dy, dx);
      const centerX = (seg.start.x + seg.end.x) / 2;
      const centerY = (seg.start.y + seg.end.y) / 2;
      return { length, angle, centerX, centerY, id: i };
    });
  }, []);

  const corners = useMemo(() => {
    return TRACK_SEGMENTS.map((seg) => seg.start);
  }, []);

  return (
    <group rotation={[-Math.PI / 2, 0, 0]} scale={[1, -1, 1]}>
      {/* Grass/Off-track */}
      <mesh position={[TRACK_WIDTH/2, TRACK_HEIGHT/2, -0.1]} receiveShadow>
        <planeGeometry args={[3000, 3000]} />
        <meshStandardMaterial color="#1a472a" roughness={1} />
      </mesh>
      
      {/* Track Segments */}
      {segments.map((seg) => (
        <mesh key={seg.id} position={[seg.centerX, seg.centerY, 0.1]} rotation={[0, 0, seg.angle]} receiveShadow>
          <planeGeometry args={[seg.length, TRACK_RADIUS * 2]} />
          <meshStandardMaterial color="#333" roughness={0.8} />
        </mesh>
      ))}

      {/* Smooth Corners */}
      {corners.map((pos, i) => (
        <mesh key={i} position={[pos.x, pos.y, 0.1]} receiveShadow>
          <circleGeometry args={[TRACK_RADIUS, 32]} />
          <meshStandardMaterial color="#333" roughness={0.8} />
        </mesh>
      ))}
      
      {/* Start Line */}
      <mesh position={[625, 750, 0.11]} rotation={[0, 0, 0]}>
        <planeGeometry args={[10, TRACK_RADIUS * 2]} />
        <meshStandardMaterial color="white" />
      </mesh>
    </group>
  );
};

const GameScene = ({ 
  localPlayerRef, 
  players, 
  packages,
  myId 
}: { 
  localPlayerRef: React.MutableRefObject<any>, 
  players: Record<string, Player>, 
  packages: Package[],
  myId: string | null 
}) => {
  const { camera } = useThree();
  const carRef = useRef<THREE.Group>(null);

  const { trees, rocks } = useMemo(() => {
    const treeData: { pos: [number, number, number], scale: number }[] = [];
    const rockData: { pos: [number, number, number], scale: number }[] = [];
    const count = 350; 
    const seed = 42;
    const rng = (s: number) => {
        const x = Math.sin(s) * 10000;
        return x - Math.floor(x);
    };
    let s = seed;

    for (let i = 0; i < count; i++) {
      const x = rng(s++) * 2400 - 800; 
      const z = rng(s++) * 2200 - 800;
      
      if (!isPointOnTrackMath(x, z, 20)) {
        const type = rng(s++) > 0.4 ? 'tree' : 'rock';
        const scale = type === 'tree' ? 2.5 + rng(s++) * 3.5 : 3 + rng(s++) * 5;
        const pos: [number, number, number] = [x, 0, z];
        if (type === 'tree') treeData.push({ pos, scale });
        else rockData.push({ pos, scale });
      }
    }
    return { trees: treeData, rocks: rockData };
  }, []);
  
  useFrame((state, delta) => {
    if (localPlayerRef.current && carRef.current) {
      const p = localPlayerRef.current;
      
      carRef.current.position.set(p.x, p.z || 0, p.y);
      carRef.current.rotation.y = -p.angle + Math.PI/2; 

      // Camera Follow
      const dist = 40;
      const height = 20;
      const angle = p.angle;
      
      const targetCamX = p.x - Math.cos(angle) * dist;
      const targetCamZ = p.y - Math.sin(angle) * dist;
      
      camera.position.lerp(new THREE.Vector3(targetCamX, height, targetCamZ), 0.1);
      camera.lookAt(p.x, 0, p.y);
    }
  });

  return (
    <>
      <ambientLight intensity={0.5} />
      <directionalLight 
        position={[600, 300, 425]} 
        intensity={1} 
        castShadow 
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-700}
        shadow-camera-right={700}
        shadow-camera-top={700}
        shadow-camera-bottom={-700}
        shadow-camera-far={1000}
      />
      <Environment preset="sunset" />
      
      <TrackMesh />

      {/* Ramps */}
      {RAMPS.map((ramp, i) => (
          <Ramp key={i} {...ramp} />
      ))}
      
      {packages.map(pkg => (
          <PackageMesh key={pkg.id} pkg={pkg} />
      ))}

      {packages.filter(p => p.carrierId === myId && p.status === 'picked_up').map(pkg => (
          <DeliveryZone key={`zone_${pkg.id}`} x={pkg.destX} y={pkg.destY} />
      ))}
      
      <TreeInstances data={trees} />
      <RockInstances data={rocks} />
      
      <group ref={carRef}>
        <CarModel color={players[myId || '']?.color || 'red'} isLocal drifting={localPlayerRef.current?.drifting} />
      </group>
      
      {Object.values(players).map(p => {
        if (p.id === myId) return null;
        return (
          <group key={p.id} position={[p.x, p.z || 0, p.y]} rotation={[0, -p.angle + Math.PI/2, 0]}>
            <CarModel color={p.color} drifting={p.drifting} />
            <Text position={[0, 3, 0]} fontSize={2} color="white" anchorX="center" anchorY="middle">
              {p.name}
            </Text>
          </group>
        );
      })}
    </>
  );
};

// Particle System Component
const ParticleSystem = ({ localPlayerRef }: { localPlayerRef: React.MutableRefObject<any> }) => {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const particlesRef = useRef<{x: number, y: number, life: number, vx: number, vy: number}[]>([]);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useFrame(() => {
    if (!meshRef.current || !localPlayerRef.current) return;

    const p = localPlayerRef.current;
    
    // Spawn particles if drifting
    if (p.drifting && Math.abs(p.speed) > 0.5) {
        if (Math.random() > 0.5) {
            particlesRef.current.push({
                x: p.x + (Math.random() - 0.5) * 2,
                y: p.y + (Math.random() - 0.5) * 2,
                life: 1.0,
                vx: (Math.random() - 0.5) * 0.2,
                vy: (Math.random() - 0.5) * 0.2
            });
        }
    }

    // Update particles
    for (let i = particlesRef.current.length - 1; i >= 0; i--) {
        const pt = particlesRef.current[i];
        pt.life -= 0.02;
        pt.x += pt.vx;
        pt.y += pt.vy;
        
        if (pt.life <= 0) {
            particlesRef.current.splice(i, 1);
        }
    }

    // Update InstancedMesh
    meshRef.current.count = particlesRef.current.length;
    particlesRef.current.forEach((pt, i) => {
        dummy.position.set(pt.x, 1, pt.y);
        dummy.rotation.x = -Math.PI / 2;
        const scale = pt.life * 1.5;
        dummy.scale.set(scale, scale, scale);
        dummy.updateMatrix();
        meshRef.current!.setMatrixAt(i, dummy.matrix);
        // We could update color/opacity here if we used a custom shader or instance color attribute
        // For now, size scaling simulates fading nicely enough with standard material
    });
    meshRef.current.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, 1000]}>
      <planeGeometry args={[1, 1]} />
      <meshBasicMaterial color="#888" transparent opacity={0.5} depthWrite={false} />
    </instancedMesh>
  );
};

export default function GameCanvas({ initialPlayers, initialPackages, onLeave, isSinglePlayer }: { initialPlayers?: Record<string, Player>, initialPackages?: Package[], onLeave: () => void, isSinglePlayer?: boolean }) {
  // Sanitize initial players to handle Infinity/null issue
  const sanitizedInitial = useMemo(() => {
      if (!initialPlayers) return {};
      return Object.entries(initialPlayers).reduce((acc, [id, p]) => {
        acc[id] = { ...p, score: p.score || 0, deliveries: p.deliveries || 0 };
        return acc;
      }, {} as Record<string, Player>);
  }, [initialPlayers]);

  const [players, setPlayers] = useState<Record<string, Player>>(sanitizedInitial);
  const [packages, setPackages] = useState<Package[]>(initialPackages || []);
  const [myId, setMyId] = useState<string | null>(isSinglePlayer ? 'local' : (socket.id || null));
  const [nitro, setNitro] = useState(100);
  const lastEmitTime = useRef(0);
  const [debugInfo, setDebugInfo] = useState<any>({});
  
  // Local state for smooth physics
  const localPlayer = useRef<{
    x: number;
    y: number;
    z: number;
    vz: number;
    angle: number;
    speed: number;
    keys: Record<string, boolean>;
    nitro: number;
    drifting: boolean;
  }>({
    x: 650,
    y: 750,
    z: 0,
    vz: 0,
    angle: Math.PI,
    speed: 0,
    keys: {},
    nitro: 100,
    drifting: false,
  });

  // Initialize local player position from props if available
  useEffect(() => {
      if (myId && players[myId]) {
          const p = players[myId];
          localPlayer.current.x = p.x;
          localPlayer.current.y = p.y;
          localPlayer.current.angle = p.angle;
      }
  }, [myId]); // Run once when ID is confirmed

  useEffect(() => {
    if (isSinglePlayer) return;

    // Socket event listeners
    socket.on('connect', () => {
      setMyId(socket.id || null);
    });

    socket.on('playerJoinedRoom', (player: unknown) => {
      const p = player as Player;
      setPlayers((prev) => ({ ...prev, [p.id]: { ...p, score: 0, deliveries: 0 } }));
    });

    socket.on('playerMoved', (player: unknown) => {
      const p = player as Player;
      setPlayers((prev) => {
        // Don't update local player from server to avoid jitter
        if (p.id === socket.id) return prev;
        return { ...prev, [p.id]: { ...p, score: p.score || 0, deliveries: p.deliveries || 0 } };
      });
    });
    
    socket.on('packageUpdate', (pkg: Package) => {
        setPackages(prev => prev.map(p => p.id === pkg.id ? pkg : p));
    });

    socket.on('playerScoreUpdate', ({ id, score, deliveries }) => {
        setPlayers(prev => ({
            ...prev,
            [id]: { ...prev[id], score, deliveries }
        }));
    });

    socket.on('packageDelivered', ({ oldId, newPackage }) => {
        setPackages(prev => [
            ...prev.filter(p => p.id !== oldId),
            newPackage
        ]);
    });

    socket.on('playerDisconnected', (id: string) => {
      setPlayers((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    });

    return () => {
      socket.off('connect');
      socket.off('playerJoinedRoom');
      socket.off('playerMoved');
      socket.off('playerDisconnected');
      socket.off('packageUpdate');
      socket.off('playerScoreUpdate');
      socket.off('packageDelivered');
    };
  }, []);

  // Input handling
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      localPlayer.current.keys[e.code] = true;
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      localPlayer.current.keys[e.code] = false;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // Physics Loop (runs independently of 3D render loop)
  useEffect(() => {
    let animationFrameId: number;

    const updatePhysics = () => {
      const p = localPlayer.current;
      
      // Acceleration
      if (p.keys['ArrowUp'] || p.keys['KeyW']) {
        p.speed += ACCELERATION;
      } else if (p.keys['ArrowDown'] || p.keys['KeyS']) {
        p.speed -= ACCELERATION;
      } else {
        p.speed *= FRICTION;
      }

      // Nitro
      if ((p.keys['ShiftLeft'] || p.keys['ShiftRight']) && p.nitro > 0) {
          p.speed += NITRO_ACCEL;
          p.nitro = Math.max(0, p.nitro - 1);
      } else {
          p.nitro = Math.min(100, p.nitro + 0.2);
      }
      setNitro(p.nitro);

      // Drifting Logic
      const isTurning = p.keys['ArrowLeft'] || p.keys['KeyA'] || p.keys['ArrowRight'] || p.keys['KeyD'];
      const wantsDrift = p.keys['Space'];
      
      if (wantsDrift && isTurning && Math.abs(p.speed) > 1.5) {
          p.drifting = true;
      } else {
          p.drifting = false;
      }

      // Max Speed Cap
      const isNitroActive = (p.keys['ShiftLeft'] || p.keys['ShiftRight']) && p.nitro > 0;
      const currentMaxSpeed = isNitroActive ? NITRO_SPEED : MAX_SPEED;
      
      if (p.speed > currentMaxSpeed) {
          if (isNitroActive) {
              p.speed = currentMaxSpeed;
          } else {
              p.speed = Math.max(currentMaxSpeed, p.speed * 0.98);
          }
      }
      if (p.speed < -MAX_SPEED / 2) p.speed = -MAX_SPEED / 2;

      // Turning
      if (Math.abs(p.speed) > 0.1) {
        let turn = TURN_SPEED * (p.speed / MAX_SPEED);
        
        if (p.drifting) {
            turn *= 1.5; // Sharper turn
            p.speed *= 0.98; // Slight drag while drifting
        }

        if (p.keys['ArrowLeft'] || p.keys['KeyA']) {
          p.angle -= turn;
        }
        if (p.keys['ArrowRight'] || p.keys['KeyD']) {
          p.angle += turn;
        }
      }

      // Movement
      p.x += Math.cos(p.angle) * p.speed;
      p.y += Math.sin(p.angle) * p.speed;

      // Ramp & Jump Physics
      let onRamp = false;
      let rampHeight = 0;

      for (const ramp of RAMPS) {
          // Transform player pos to ramp local space
          const dx = p.x - ramp.x;
          const dy = p.y - ramp.y;
          // Rotate -ramp.angle
          const localX = dx * Math.cos(-ramp.angle) - dy * Math.sin(-ramp.angle);
          const localY = dx * Math.sin(-ramp.angle) + dy * Math.cos(-ramp.angle);

          // Check bounds (ramp starts at 0,0 in local space, extends +x by length, centered on z by width)
          // Actually my Ramp component centers the ramp at x,y?
          // Looking at Ramp component: <group position={[x, 0, y]} rotation={[0, -angle, 0]}>
          // Inside: <mesh position={[length/2, height/2, 0]} ...>
          // So ramp starts at x,y and goes length in direction of angle.
          // Width is centered.
          
          if (localX >= 0 && localX <= ramp.length && Math.abs(localY) <= ramp.width / 2) {
              onRamp = true;
              const progress = localX / ramp.length;
              rampHeight = progress * ramp.height;
              
              // If we are on the ramp, we should be at least at ramp height
              if (p.z < rampHeight) {
                  p.z = rampHeight;
                  p.vz = 0; // Grounded on ramp
                  
                  // If moving fast near the end, prepare for jump?
                  // Actually, if we just set z = rampHeight, when we leave the ramp, z will be high.
                  // We need to impart vertical velocity based on slope if we leave it.
                  // Slope = height / length.
                  // Vertical speed = horizontal speed * slope.
                  if (progress > 0.9 && p.speed > 1.0) {
                      p.vz = p.speed * (ramp.height / ramp.length) + JUMP_FORCE;
                  }
              }
              break; 
          }
      }

      if (!onRamp) {
          // Gravity
          if (p.z > 0) {
              p.vz -= GRAVITY;
              p.z += p.vz;
              
              if (p.z < 0) {
                  p.z = 0;
                  p.vz = 0;
                  // Landing impact?
              }
          } else {
              p.z = 0;
              p.vz = 0;
          }
      }
      let minD2 = Infinity;
      
      TRACK_SEGMENTS.forEach(seg => {
          const pt = getClosestPointOnSegment({x: p.x, y: p.y}, seg.start, seg.end);
          const d2 = (pt.x - p.x)**2 + (pt.y - p.y)**2;
          if (d2 < minD2) {
              minD2 = d2;
          }
      });

      // Track Collision (Off-track logic)
      if (Math.sqrt(minD2) > TRACK_RADIUS) {
        p.speed *= 0.9; // Rapidly slow down
        if (p.speed > 1.2) p.speed = 1.2;
        if (p.speed < -0.75) p.speed = -0.75;
        p.drifting = false; 
      }

      // Check for package pickups
      packages.forEach(pkg => {
          if (pkg.status === 'waiting') {
              const dist = Math.sqrt((pkg.x - p.x)**2 + (pkg.y - p.y)**2);
              if (dist < 50) {
                  if (isSinglePlayer) {
                      // Handle pickup locally
                      setPackages(prev => prev.map(pp => pp.id === pkg.id ? { ...pp, status: 'picked_up', carrierId: 'local' } : pp));
                  } else if (socket.connected) {
                      socket.emit('pickupPackage', pkg.id);
                  }
              }
          }
      });

      // Check for deliveries
      const myPackage = packages.find(pkg => pkg.carrierId === myId && pkg.status === 'picked_up');
      if (myPackage) {
          const dist = Math.sqrt((myPackage.destX - p.x)**2 + (myPackage.destY - p.y)**2);
          if (dist < 50) {
               if (isSinglePlayer) {
                   // Handle delivery locally
                   setPlayers(prev => ({
                       ...prev,
                       'local': {
                           ...prev['local'],
                           score: (prev['local'].score || 0) + myPackage.value,
                           deliveries: (prev['local'].deliveries || 0) + 1
                       }
                   }));
                   // Remove old package and spawn new one
                   setPackages(prev => {
                       const filtered = prev.filter(pp => pp.id !== myPackage.id);
                       const newPkg: Package = {
                           id: `pkg_${Date.now()}`,
                           x: Math.random() * 1000 + 100,
                           y: Math.random() * 600 + 100,
                           destX: Math.random() * 1000 + 100,
                           destY: Math.random() * 600 + 100,
                           value: Math.floor(Math.random() * 50) + 10,
                           status: 'waiting',
                           carrierId: null
                       };
                       return [...filtered, newPkg];
                   });
               } else if (socket.connected) {
                  socket.emit('deliverPackage', myPackage.id);
              }
          }
      }

      // Update Debug Info
      setDebugInfo({
          pos: { x: p.x.toFixed(1), y: p.y.toFixed(1), z: p.z.toFixed(1) },
          vel: { z: p.vz.toFixed(3) },
          speed: p.speed.toFixed(2),
          angle: (p.angle * 180 / Math.PI).toFixed(1),
          nitro: p.nitro.toFixed(1),
          drifting: p.drifting,
          grounded: !onRamp && p.z <= 0,
          onRamp,
          packages: packages.length,
          fps: (1000 / (Date.now() - lastEmitTime.current)).toFixed(0) // Rough estimate
      });

      // Send update (Throttled to 30ms ~ 33 updates/sec)
      const now = Date.now();
      if (!isSinglePlayer && socket.connected && now - lastEmitTime.current > 30) {
        socket.emit('playerMovement', {
          x: p.x,
          y: p.y,
          z: p.z,
          angle: p.angle,
          speed: p.speed,
          nitro: p.nitro,
          drifting: p.drifting
        });
        lastEmitTime.current = now;
      }

      animationFrameId = requestAnimationFrame(updatePhysics);
    };

    updatePhysics();

    return () => {
      cancelAnimationFrame(animationFrameId);
    };
  }, [packages, myId]); 

  return (
    <div className="relative w-full h-screen bg-slate-900 overflow-hidden">
      <Canvas shadows resize={{ scroll: false }}>
        <color attach="background" args={['#0f172a']} />
        <PerspectiveCamera makeDefault position={[0, 50, 50]} fov={60} far={1000} />
        <fog attach="fog" args={['#0f172a', 100, 900]} />
        <GameScene localPlayerRef={localPlayer} players={players} packages={packages} myId={myId} />
        
        {/* Particles System */}
        <ParticleSystem localPlayerRef={localPlayer} />

        <OrbitControls enabled={false} />
      </Canvas>
      
      {/* HUD Overlay */}
      {/* Top Left: Leaderboard */}
      <div className="absolute top-6 left-6 flex flex-col gap-3 pointer-events-none">
          {/* Debug Window */}
          <div className="bg-black/80 text-green-400 p-3 rounded-xl border border-green-900/50 backdrop-blur-md w-64 font-mono text-xs">
              <div className="text-xs text-green-600 uppercase tracking-wider mb-2 font-bold border-b border-green-900/50 pb-1">Debug Info</div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                  <span>POS X:</span> <span className="text-right">{debugInfo.pos?.x}</span>
                  <span>POS Y:</span> <span className="text-right">{debugInfo.pos?.y}</span>
                  <span>POS Z:</span> <span className="text-right">{debugInfo.pos?.z}</span>
                  <span>SPEED:</span> <span className="text-right">{debugInfo.speed}</span>
                  <span>ANGLE:</span> <span className="text-right">{debugInfo.angle}°</span>
                  <span>NITRO:</span> <span className="text-right">{debugInfo.nitro}</span>
                  <span>DRIFT:</span> <span className="text-right">{debugInfo.drifting ? 'YES' : 'NO'}</span>
                  <span>RAMP:</span> <span className="text-right">{debugInfo.onRamp ? 'YES' : 'NO'}</span>
                  <span>PKGS:</span> <span className="text-right">{debugInfo.packages}</span>
                  <span>MODE:</span> <span className="text-right">{isSinglePlayer ? 'SOLO' : 'MULTI'}</span>
              </div>
          </div>

          <div className="bg-black/50 text-white p-5 rounded-xl border border-white/10 backdrop-blur-md w-64">
              <div className="text-xs text-slate-400 uppercase tracking-wider mb-2 font-bold">Leaderboard</div>
              <div className="space-y-2">
                  {Object.values(players)
                    .map(p => p as Player)
                    .sort((a, b) => (b.score || 0) - (a.score || 0))
                    .slice(0, 5)
                    .map((p, i) => (
                      <div key={p.id} className="flex justify-between text-sm">
                          <span className={`${p.id === socket.id ? 'text-yellow-400 font-bold' : 'text-slate-300'} truncate max-w-[140px]`}>
                              {i+1}. {p.name}
                          </span>
                          <span className="font-mono text-green-400 font-bold">
                              ${p.score || 0}
                          </span>
                      </div>
                  ))}
              </div>
          </div>
          
          {/* Back Button */}
          <button 
            onClick={onLeave}
            className="pointer-events-auto bg-red-600/80 hover:bg-red-500 text-white text-xs font-bold py-2 px-4 rounded-lg backdrop-blur-md transition-colors shadow-lg w-fit"
          >
            EXIT GAME
          </button>
      </div>

      {/* Top Center: Current Status */}
      <div className="absolute top-6 left-1/2 -translate-x-1/2 pointer-events-none">
          <div className="bg-black/50 text-white px-8 py-4 rounded-full border border-white/10 backdrop-blur-md flex items-center gap-8">
              <div className="text-center">
                  <div className="text-xs text-slate-400 uppercase tracking-wider font-bold">Earnings</div>
                  <div className="text-3xl font-mono font-bold text-green-400 leading-none">
                      ${players[socket.id || '']?.score || 0}
                  </div>
              </div>
              <div className="w-px h-12 bg-white/20"></div>
              <div className="text-center">
                  <div className="text-xs text-slate-400 uppercase tracking-wider font-bold">Deliveries</div>
                  <div className="text-2xl font-mono text-slate-300 leading-none">
                      {players[socket.id || '']?.deliveries || 0}
                  </div>
              </div>
          </div>
          
          {/* Active Delivery Indicator */}
          {packages.find(p => p.carrierId === myId && p.status === 'picked_up') && (
              <div className="mt-4 bg-green-600 text-white px-4 py-2 rounded-full text-center font-bold animate-pulse shadow-lg">
                  DELIVER PACKAGE!
              </div>
          )}
      </div>

      {/* Bottom Center: Nitro Bar */}
      <div className="absolute bottom-10 left-1/2 -translate-x-1/2 pointer-events-none w-80">
          <div className="flex justify-between text-xs text-slate-400 uppercase tracking-wider font-bold mb-2">
              <span>Nitro</span>
              <span>{Math.round(nitro)}%</span>
          </div>
          <div className="w-full h-4 bg-slate-800/50 rounded-full overflow-hidden border border-white/20 backdrop-blur-md">
              <div 
                className="h-full bg-gradient-to-r from-blue-600 via-blue-400 to-cyan-300 shadow-[0_0_15px_rgba(59,130,246,0.6)]"
                style={{ width: `${nitro}%` }}
              />
          </div>
      </div>

      {/* Bottom Left: Controls (Faded) */}
      <div className="absolute bottom-6 left-6 text-white pointer-events-none opacity-50 hover:opacity-100 transition-opacity duration-300">
        <div className="bg-black/40 p-5 rounded-xl backdrop-blur-md border border-white/10">
            <h3 className="font-bold text-sm mb-2 text-yellow-400/80">Controls</h3>
            <ul className="text-xs space-y-1 font-mono text-slate-300">
            <li>W / UP : Accelerate</li>
            <li>S / DOWN : Brake</li>
            <li>A / D  : Turn</li>
            <li>SPACE  : Drift</li>
            <li>SHIFT  : Nitro</li>
            </ul>
        </div>
      </div>
    </div>
  );
}
