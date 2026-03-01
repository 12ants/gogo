/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import { createServer as createViteServer } from "vite";

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer);
  const PORT = 3000;

  // Game State
  type Player = {
    id: string;
    x: number;
    y: number;
    angle: number;
    color: string;
    name: string;
    speed: number;
    score: number;
    deliveries: number;
    nitro: number;
    drifting: boolean;
    z?: number;
  };

  type Package = {
    id: string;
    x: number;
    y: number;
    destX: number;
    destY: number;
    status: 'waiting' | 'picked_up';
    carrierId: string | null;
    value: number;
  };

  type Room = {
    id: string;
    players: Record<string, Player>;
    packages: Package[];
    status: 'waiting' | 'racing';
    hostId: string;
  };

  const rooms: Record<string, Room> = {};
  const socketRoomMap: Record<string, string> = {};

  const DELIVERY_SPOTS = [
    { x: 625, y: 750 },  // Start Line
    { x: 1100, y: 150 }, // Top Right
    { x: 950, y: 600 },  // Bottom Right
    { x: 600, y: 400 },  // Middle
    { x: 300, y: 100 },  // Top Left
    { x: 150, y: 500 },  // Bottom Left
    { x: 750, y: 100 },  // Top Middle
    { x: 450, y: 300 },  // Inner Left
  ];

  // Helper to generate room code
  const generateRoomCode = () => {
    return Math.random().toString(36).substring(2, 8).toUpperCase();
  };

  const generatePackage = (id: string): Package => {
    const startIdx = Math.floor(Math.random() * DELIVERY_SPOTS.length);
    let destIdx = Math.floor(Math.random() * DELIVERY_SPOTS.length);
    while (destIdx === startIdx) {
        destIdx = Math.floor(Math.random() * DELIVERY_SPOTS.length);
    }
    
    const start = DELIVERY_SPOTS[startIdx];
    const dest = DELIVERY_SPOTS[destIdx];
    
    // Add some random jitter to position
    const jitter = () => (Math.random() - 0.5) * 40;

    return {
        id,
        x: start.x + jitter(),
        y: start.y + jitter(),
        destX: dest.x + jitter(),
        destY: dest.y + jitter(),
        status: 'waiting',
        carrierId: null,
        value: 100 + Math.floor(Math.random() * 100)
    };
  };

  const COLORS = [
    { name: 'Red', value: 'hsl(0, 70%, 50%)' },
    { name: 'Blue', value: 'hsl(210, 70%, 50%)' },
    { name: 'Green', value: 'hsl(120, 70%, 50%)' },
    { name: 'Yellow', value: 'hsl(60, 70%, 50%)' },
    { name: 'Purple', value: 'hsl(280, 70%, 50%)' },
    { name: 'Orange', value: 'hsl(30, 70%, 50%)' },
    { name: 'Cyan', value: 'hsl(180, 70%, 50%)' },
    { name: 'Pink', value: 'hsl(330, 70%, 50%)' },
  ];

  const createPlayer = (id: string, colorInfo: { name: string, value: string }): Player => ({
    id,
    x: 650 + (Math.random() * 40 - 20),
    y: 750 + (Math.random() * 20 - 10),
    angle: Math.PI,
    color: colorInfo.value,
    name: colorInfo.name,
    speed: 0,
    score: 0,
    deliveries: 0,
    nitro: 100,
    drifting: false,
  });

  // Socket.io Logic
  io.on("connection", (socket) => {
    console.log(`Player connected: ${socket.id}`);

    // Room Management
    socket.on("createRoom", () => {
      const roomId = generateRoomCode();
      const colorInfo = COLORS[0];
      const newPlayer = createPlayer(socket.id, colorInfo);
      
      rooms[roomId] = {
        id: roomId,
        players: { [socket.id]: newPlayer },
        packages: [],
        status: 'waiting',
        hostId: socket.id
      };
      
      socketRoomMap[socket.id] = roomId;
      socket.join(roomId);
      
      socket.emit("roomCreated", { roomId, players: rooms[roomId].players, isHost: true });
    });

    socket.on("joinRoom", ({ roomId }) => {
      if (rooms[roomId] && rooms[roomId].status === 'waiting') {
        const room = rooms[roomId];
        const usedColors = Object.values(room.players).map(p => p.name);
        const availableColor = COLORS.find(c => !usedColors.includes(c.name)) || COLORS[Math.floor(Math.random() * COLORS.length)];
        
        const newPlayer = createPlayer(socket.id, availableColor);
        
        room.players[socket.id] = newPlayer;
        socketRoomMap[socket.id] = roomId;
        socket.join(roomId);
        
        // Notify the joiner
        socket.emit("roomJoined", { roomId, players: room.players, isHost: false });
        
        // Notify others in the room
        socket.to(roomId).emit("playerJoinedRoom", newPlayer);
      } else {
        socket.emit("error", "Room not found or game already started");
      }
    });

    socket.on("startGame", () => {
      const roomId = socketRoomMap[socket.id];
      if (roomId && rooms[roomId] && rooms[roomId].hostId === socket.id) {
        rooms[roomId].status = 'racing';
        
        // Spawn initial packages (2 per player + 2 extra)
        const playerCount = Object.keys(rooms[roomId].players).length;
        const packageCount = playerCount * 2 + 2;
        
        for (let i = 0; i < packageCount; i++) {
            rooms[roomId].packages.push(generatePackage(`pkg_${Date.now()}_${i}`));
        }

        io.to(roomId).emit("gameStarted", { 
            players: rooms[roomId].players, 
            packages: rooms[roomId].packages 
        });
      }
    });

    // Game Events (Scoped to Room)
    socket.on("playerMovement", (movementData) => {
      const roomId = socketRoomMap[socket.id];
      if (roomId && rooms[roomId]) {
        const player = rooms[roomId].players[socket.id];
        if (player) {
          player.x = movementData.x;
          player.y = movementData.y;
          player.angle = movementData.angle;
          player.speed = movementData.speed;
          player.nitro = movementData.nitro;
          player.drifting = movementData.drifting;
          player.z = movementData.z;
          
          socket.to(roomId).emit("playerMoved", player);
        }
      }
    });

    socket.on("pickupPackage", (packageId: string) => {
        const roomId = socketRoomMap[socket.id];
        if (roomId && rooms[roomId]) {
            const pkg = rooms[roomId].packages.find(p => p.id === packageId);
            const player = rooms[roomId].players[socket.id];
            
            // Validation: Package exists, is waiting, and player is close enough (simple server check optional but good)
            if (pkg && pkg.status === 'waiting' && player) {
                const dist = Math.sqrt((pkg.x - player.x)**2 + (pkg.y - player.y)**2);
                if (dist < 50) { // 50 units pickup range
                    pkg.status = 'picked_up';
                    pkg.carrierId = socket.id;
                    io.to(roomId).emit("packageUpdate", pkg);
                }
            }
        }
    });

    socket.on("deliverPackage", (packageId: string) => {
        const roomId = socketRoomMap[socket.id];
        if (roomId && rooms[roomId]) {
            const pkgIndex = rooms[roomId].packages.findIndex(p => p.id === packageId);
            const pkg = rooms[roomId].packages[pkgIndex];
            const player = rooms[roomId].players[socket.id];
            
            if (pkg && pkg.status === 'picked_up' && pkg.carrierId === socket.id && player) {
                const dist = Math.sqrt((pkg.destX - player.x)**2 + (pkg.destY - player.y)**2);
                if (dist < 50) { // 50 units delivery range
                    // Success!
                    player.score += pkg.value;
                    player.deliveries += 1;
                    
                    // Remove old package
                    rooms[roomId].packages.splice(pkgIndex, 1);
                    
                    // Spawn new package
                    const newPkg = generatePackage(`pkg_${Date.now()}_${Math.random()}`);
                    rooms[roomId].packages.push(newPkg);
                    
                    // Broadcast updates
                    io.to(roomId).emit("playerScoreUpdate", { id: player.id, score: player.score, deliveries: player.deliveries });
                    io.to(roomId).emit("packageDelivered", { oldId: packageId, newPackage: newPkg });
                }
            }
        }
    });

    const handlePlayerLeave = (socketId: string) => {
      const roomId = socketRoomMap[socketId];
      if (roomId && rooms[roomId]) {
        delete rooms[roomId].players[socketId];
        delete socketRoomMap[socketId];
        
        io.to(roomId).emit("playerDisconnected", socketId);
        
        // If room is empty, delete it
        if (Object.keys(rooms[roomId].players).length === 0) {
          delete rooms[roomId];
        } else if (rooms[roomId].hostId === socketId) {
            // Assign new host if host left
            const newHostId = Object.keys(rooms[roomId].players)[0];
            rooms[roomId].hostId = newHostId;
            io.to(roomId).emit("hostMigrated", newHostId);
        }
      }
    };

    socket.on("leaveRoom", () => {
        handlePlayerLeave(socket.id);
        socket.emit("leftRoom"); // Confirm to client
    });

    socket.on("disconnect", () => {
      handlePlayerLeave(socket.id);
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    // Production static file serving (if needed later)
    app.use(express.static("dist"));
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
