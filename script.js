(() => {
  // ── Constants (mirrors original C++ values) ───────────────────────
  const HEIGHT = 30;
  const WIDTH  = 50;
  const CELL_PX = 16;
  const BUILD_TIME = 20; // seconds
  const MAX_ZOMBIES = 15;
  const MAX_BULLETS = 5;

  const MODE = { BUILD: 'BUILD', NORMAL: 'NORMAL', ERASE: 'ERASE' };
  const DIR  = { TOP: 'TOP', BOTTOM: 'BOTTOM', LEFT: 'LEFT', RIGHT: 'RIGHT' };

  const TILE = { FLOOR:' ', WALL:'*', PLAYER:'@', BARRICADE:'&', ZOMBIE:'Z', BULLET:'-' };

  const spawnY = [1,4,8,14,21, 2,6,11,18,25, 1,5,14,22,28];
  const spawnX = [48,48,48,48,48, 45,45,45,45,45, 42,42,42,42,42];

  // ── Game state ─────────────────────────────────────────────────────
  let grid = [];
  let gameStatus = true;
  let currentRound = 1;
  let phase = 'build'; // 'build' | 'wave' | 'over'
  let buildStart = 0;
  let tick = 0;
  let rafId = null;
  let lastFrame = 0;
  let waveAccum = 0;
  const WAVE_STEP_MS = 50; // matches napms(50) in original wave loop

  const player = {
    x: 5, y: 15, // matches original Player() ctor: x=5, y=15 -> grid[y][x]
    health: 100,
    resource: 60,
    ammo: 10,
    mode: MODE.NORMAL,
    dir: DIR.TOP
  };

  let zombies = []; // {x,y,health,alive}
  let bullets = []; // {x,y,dy,dx,active}

  // ── Map functions (ports of initiate_map / reset_map) ──────────────
  function initiateMap(py, px){
    grid = [];
    for(let i=0;i<HEIGHT;i++){
      const row = [];
      for(let j=0;j<WIDTH;j++){
        row.push((i===0||i===HEIGHT-1||j===0||j===WIDTH-1) ? TILE.WALL : TILE.FLOOR);
      }
      grid.push(row);
    }
    grid[py][px] = TILE.PLAYER;
  }

  function resetMap(py, px){
    for(let i=0;i<HEIGHT;i++){
      for(let j=0;j<WIDTH;j++){
        if(i===0||i===HEIGHT-1||j===0||j===WIDTH-1) grid[i][j] = TILE.WALL;
        else if(grid[i][j] !== TILE.BARRICADE) grid[i][j] = TILE.FLOOR;
      }
    }
    grid[py][px] = TILE.PLAYER;
  }

  // ── Player actions (port of Player::movement / damage / shoot) ─────
  function damagePlayer(dmg){
    player.health -= dmg;
    if(player.health <= 0){
      player.health = 0;
      gameStatus = false;
    }
  }

  function shoot(){
    if(player.ammo <= 0) return false;
    player.ammo--;
    return true;
  }

  function movePlayer(ny, nx){
    if(ny < 0 || ny >= HEIGHT || nx < 0 || nx >= WIDTH) return;
    if(grid[ny][nx] === TILE.WALL){
      damagePlayer(5);
      return;
    }
    if(player.mode === MODE.NORMAL && grid[ny][nx] !== TILE.BARRICADE){
      grid[player.y][player.x] = TILE.FLOOR;
      player.x = nx; player.y = ny;
      grid[player.y][player.x] = TILE.PLAYER;
    } else if(player.mode === MODE.BUILD && player.resource > 0 && grid[ny][nx] !== TILE.BARRICADE){
      grid[player.y][player.x] = TILE.BARRICADE;
      player.x = nx; player.y = ny;
      grid[player.y][player.x] = TILE.PLAYER;
      player.resource--;
    } else if(player.mode === MODE.ERASE){
      if(grid[ny][nx] === TILE.BARRICADE) player.resource++;
      grid[player.y][player.x] = TILE.FLOOR;
      player.x = nx; player.y = ny;
      grid[player.y][player.x] = TILE.PLAYER;
    }
  }

  // ── Zombie (port of Zombie::spawn / hit / moveToward, BFS) ──────────
  function spawnZombie(sy, sx){
    return { y: sy, x: sx, health: 30, alive: true };
  }

  function hitZombie(z, dmg){
    z.health -= dmg;
    if(z.health <= 0){
      z.alive = false;
      if(grid[z.y][z.x] === TILE.ZOMBIE) grid[z.y][z.x] = TILE.FLOOR;
    }
  }

  function zombieMoveToward(z, py, px){
    if(!z.alive) return;

    const visited = Array.from({length:HEIGHT}, () => new Array(WIDTH).fill(false));
    const fromY = Array.from({length:HEIGHT}, () => new Array(WIDTH).fill(-1));
    const fromX = Array.from({length:HEIGHT}, () => new Array(WIDTH).fill(-1));

    const qy = [z.y], qx = [z.x];
    visited[z.y][z.x] = true;
    let head = 0;
    let found = false;

    const dy = [-1,1,0,0];
    const dx = [0,0,-1,1];

    while(head < qy.length){
      const cy = qy[head], cx = qx[head];
      head++;
      if(cy === py && cx === px){ found = true; break; }
      for(let d=0; d<4; d++){
        const nyv = cy + dy[d], nxv = cx + dx[d];
        if(nyv<0||nyv>=HEIGHT||nxv<0||nxv>=WIDTH) continue;
        if(visited[nyv][nxv]) continue;
        if(grid[nyv][nxv] === TILE.WALL || grid[nyv][nxv] === TILE.BARRICADE) continue;
        visited[nyv][nxv] = true;
        fromY[nyv][nxv] = cy;
        fromX[nyv][nxv] = cx;
        qy.push(nyv); qx.push(nxv);
      }
    }

    if(!found) return;

    let stepY = py, stepX = px;
    while(!(fromY[stepY][stepX] === z.y && fromX[stepY][stepX] === z.x)){
      const py2 = fromY[stepY][stepX];
      const px2 = fromX[stepY][stepX];
      stepY = py2; stepX = px2;
    }

    if(stepY === py && stepX === px){
      damagePlayer(10);
      return;
    }

    if(grid[z.y][z.x] === TILE.ZOMBIE) grid[z.y][z.x] = TILE.FLOOR;
    z.y = stepY; z.x = stepX;
    grid[z.y][z.x] = TILE.ZOMBIE;
  }

  // ── Bullet (port of Bullet::fire / step) ────────────────────────────
  function fireBullet(sy, sx, dir){
    let dy=0, dx=0;
    if(dir===DIR.TOP) dy=-1;
    if(dir===DIR.BOTTOM) dy=1;
    if(dir===DIR.LEFT) dx=-1;
    if(dir===DIR.RIGHT) dx=1;
    return { y: sy, x: sx, dy, dx, active: true };
  }

  function stepBullet(b){
    if(!b.active) return null;
    if(grid[b.y][b.x] === TILE.BULLET) grid[b.y][b.x] = TILE.FLOOR;

    const ny = b.y + b.dy, nx = b.x + b.dx;

    if(ny<=0||ny>=HEIGHT-1||nx<=0||nx>=WIDTH-1){ b.active=false; return null; }
    if(grid[ny][nx]===TILE.WALL || grid[ny][nx]===TILE.BARRICADE){ b.active=false; return null; }
    if(grid[ny][nx]===TILE.ZOMBIE){ b.active=false; return {y:ny,x:nx}; }

    b.y=ny; b.x=nx;
    grid[b.y][b.x] = TILE.BULLET;
    return null;
  }

  // ── Round parameters (mirrors original branching) ──────────────────
  function zombieCountForRound(round){
    if(round <= 2) return 5;
    if(round === 5) return 10;
    return 15;
  }
  function zombieSpeedForRound(round){
    if(round <= 2) return 10;
    if(round === 4) return 7;
    return 4;
  }

  // ── DOM / rendering ──────────────────────────────────────────────────
  const boardEl = document.getElementById('board');
  let cellEls = [];

  function buildBoardDOM(){
    boardEl.style.gridTemplateColumns = `repeat(${WIDTH}, ${CELL_PX}px)`;
    boardEl.style.gridTemplateRows = `repeat(${HEIGHT}, ${CELL_PX}px)`;
    boardEl.innerHTML = '';
    cellEls = [];
    for(let i=0;i<HEIGHT;i++){
      const rowEls = [];
      for(let j=0;j<WIDTH;j++){
        const d = document.createElement('div');
        d.className = 'cell floor';
        boardEl.appendChild(d);
        rowEls.push(d);
      }
      cellEls.push(rowEls);
    }
  }

  function classForTile(t){
    switch(t){
      case TILE.WALL: return 'cell wall';
      case TILE.BARRICADE: return 'cell barricade';
      case TILE.PLAYER: return 'cell player ' + faceClass();
      case TILE.ZOMBIE: return 'cell zombie';
      case TILE.BULLET: return 'cell bullet';
      default: return 'cell floor';
    }
  }

  function faceClass(){
    switch(player.dir){
      case DIR.TOP: return 'face-top';
      case DIR.BOTTOM: return 'face-bottom';
      case DIR.LEFT: return 'face-left';
      case DIR.RIGHT: return 'face-right';
      default: return 'face-top';
    }
  }

  function renderBoard(){
    for(let i=0;i<HEIGHT;i++){
      for(let j=0;j<WIDTH;j++){
        const cls = classForTile(grid[i][j]);
        if(cellEls[i][j].className !== cls) cellEls[i][j].className = cls;
      }
    }
  }

  function renderHUD(){
    document.getElementById('hpVal').textContent = Math.max(0, player.health);
    document.getElementById('hpBar').style.width = Math.max(0,player.health) + '%';
    document.getElementById('resVal').textContent = player.resource;
    document.getElementById('resBar').style.width = Math.min(100, player.resource) + '%';
    document.getElementById('ammoVal').textContent = player.ammo;
    document.getElementById('ammoBar').style.width = Math.min(100, player.ammo*10) + '%';
    document.getElementById('modeVal').textContent = player.mode;
    document.getElementById('modeStat').className = 'stat mode mode-' + player.mode;
    document.getElementById('roundTag').textContent = 'ROUND ' + String(currentRound).padStart(2,'0');
  }

  function renderBuildBanner(remaining){
    const banner = document.getElementById('buildBanner');
    if(phase !== 'build'){ banner.style.display = 'none'; return; }
    banner.style.display = 'flex';
    const pct = Math.max(0, Math.min(100, (remaining / BUILD_TIME) * 100));
    document.getElementById('buildRing').style.setProperty('--pct', pct.toFixed(0));
    document.getElementById('buildSecs').textContent = Math.max(0, remaining);
    document.getElementById('zombieCountMsg').textContent = zombieCountForRound(currentRound);
  }

  // ── Input handling ───────────────────────────────────────────────────
  const keysDownThisFrame = new Set();

  window.addEventListener('keydown', (e) => {
    if(phase === 'over') return;
    const k = e.key.toLowerCase();

    if(['w','a','s','d',' ','arrowup','arrowdown','arrowleft','arrowright'].includes(k)){
      e.preventDefault();
    }

    if(phase === 'build'){
      handleBuildKey(k);
    } else if(phase === 'wave'){
      handleWaveKey(k, e.key);
    }
  }, { passive:false });

  function handleBuildKey(k){
    let ny = player.y, nx = player.x;
    switch(k){
      case 'w': ny--; player.dir = DIR.TOP; break;
      case 's': ny++; player.dir = DIR.BOTTOM; break;
      case 'a': nx--; player.dir = DIR.LEFT; break;
      case 'd': nx++; player.dir = DIR.RIGHT; break;
      case 'b': player.mode = MODE.BUILD; renderHUD(); return;
      case 'n': player.mode = MODE.NORMAL; renderHUD(); return;
      case 'm': player.mode = MODE.ERASE; renderHUD(); return;
      case 'q': endGame(false, 'Mission aborted.'); return;
      default: return;
    }
    if(ny!==player.y || nx!==player.x) movePlayer(ny, nx);
    renderBoard(); renderHUD();
    if(!gameStatus) endGame(false, 'You were overwhelmed.');
  }

  function handleWaveKey(k, rawKey){
    let ny = player.y, nx = player.x;
    let moved = false;
    switch(k){
      case 'w': ny--; player.dir = DIR.TOP; moved=true; break;
      case 's': ny++; player.dir = DIR.BOTTOM; moved=true; break;
      case 'a': nx--; player.dir = DIR.LEFT; moved=true; break;
      case 'd': nx++; player.dir = DIR.RIGHT; moved=true; break;
      case 'arrowup': player.dir = DIR.TOP; break;
      case 'arrowdown': player.dir = DIR.BOTTOM; break;
      case 'arrowleft': player.dir = DIR.LEFT; break;
      case 'arrowright': player.dir = DIR.RIGHT; break;
      case ' ':
        if(shoot()){
          for(let i=0;i<bullets.length;i++){
            if(!bullets[i].active){ bullets[i] = fireBullet(player.y, player.x, player.dir); break; }
          }
        }
        break;
      case 'q': endGame(false, 'Mission aborted.'); return;
      default: return;
    }
    if(moved && (ny!==player.y || nx!==player.x)) movePlayer(ny, nx);
    renderBoard(); renderHUD();
    if(!gameStatus) endGame(false);
  }

  // ── Phase: BUILD ─────────────────────────────────────────────────────
  function startBuildPhase(){
    phase = 'build';
    resetMap(player.y, player.x);
    bullets = Array.from({length:MAX_BULLETS}, () => ({x:0,y:0,dy:0,dx:0,active:false}));
    zombies = [];
    buildStart = performance.now();
    renderBoard(); renderHUD();
    document.getElementById('buildBanner').style.display = 'flex';
    requestAnimationFrame(buildLoop);
  }

  function buildLoop(now){
    if(phase !== 'build') return;
    const elapsed = (now - buildStart) / 1000;
    const remaining = Math.ceil(BUILD_TIME - elapsed);
    renderBuildBanner(remaining);
    if(remaining <= 0){
      player.mode = MODE.NORMAL;
      renderHUD();
      startWavePhase();
      return;
    }
    rafId = requestAnimationFrame(buildLoop);
  }

  // ── Phase: WAVE ──────────────────────────────────────────────────────
  function startWavePhase(){
    phase = 'wave';
    document.getElementById('buildBanner').style.display = 'none';

    const count = zombieCountForRound(currentRound);
    zombies = [];
    for(let i=0;i<MAX_ZOMBIES;i++) zombies.push({y:0,x:0,health:30,alive:false});
    for(let i=0;i<count;i++){
      if(grid[spawnY[i]][spawnX[i]] === TILE.FLOOR){
        zombies[i] = spawnZombie(spawnY[i], spawnX[i]);
        grid[zombies[i].y][zombies[i].x] = TILE.ZOMBIE;
      }
    }
    renderBoard(); renderHUD();
    tick = 0;
    lastFrame = performance.now();
    waveAccum = 0;
    rafId = requestAnimationFrame(waveLoop);
  }

  function waveLoop(now){
    if(phase !== 'wave') return;
    const dt = now - lastFrame;
    lastFrame = now;
    waveAccum += dt;

    while(waveAccum >= WAVE_STEP_MS){
      waveAccum -= WAVE_STEP_MS;
      waveStep();
      if(phase !== 'wave') return; // ended mid-loop
    }

    renderBoard(); renderHUD();
    rafId = requestAnimationFrame(waveLoop);
  }

  function waveStep(){
    tick++;
    const count = zombieCountForRound(currentRound);
    const speed = zombieSpeedForRound(currentRound);

    const aliveCount = zombies.slice(0,count).filter(z=>z.alive).length;
    if(aliveCount === 0){
      roundComplete();
      return;
    }

    // bullets
    for(const b of bullets){
      if(!b.active) continue;
      const hit = stepBullet(b);
      if(hit){
        for(let j=0;j<count;j++){
          const z = zombies[j];
          if(z.alive && z.y===hit.y && z.x===hit.x){ hitZombie(z, 30); break; }
        }
      }
    }

    // zombies
    if(tick % speed === 0){
      for(let i=0;i<count;i++){
        const z = zombies[i];
        if(!z.alive) continue;
        zombieMoveToward(z, player.y, player.x);
        if(!gameStatus) break;
      }
      if(grid[player.y][player.x] !== TILE.PLAYER){
        grid[player.y][player.x] = TILE.PLAYER;
      }
    }

    if(!gameStatus){
      endGame(false);
    }
  }

  function roundComplete(){
    player.ammo += 10;
    player.resource += 60;
    currentRound++;
    renderHUD();
    startBuildPhase();
  }

  // ── Start / End ──────────────────────────────────────────────────────
  function resetGame(){
    gameStatus = true;
    currentRound = 1;
    player.x = 5; player.y = 15;
    player.health = 100; player.resource = 60; player.ammo = 10;
    player.mode = MODE.NORMAL; player.dir = DIR.TOP;
    initiateMap(player.y, player.x);
    buildBoardDOM();
    renderBoard();
    renderHUD();
    startBuildPhase();
  }

  function endGame(won, msg){
    if(rafId) cancelAnimationFrame(rafId);
    phase = 'over';
    document.getElementById('endTitle').textContent = won ? 'Outpost Holds' : 'Outpost Lost';
    document.getElementById('endMsg').textContent = msg;
    document.getElementById('endStats').textContent = `Reached round ${currentRound}`;
    document.getElementById('endOverlay').classList.remove('hidden');
  }

  document.getElementById('startBtn').addEventListener('click', () => {
    document.getElementById('startOverlay').classList.add('hidden');
    resetGame();
  });

  document.getElementById('restartBtn').addEventListener('click', () => {
    document.getElementById('endOverlay').classList.add('hidden');
    resetGame();
  });

  // Initial static board so it's not blank before "Deploy"
  initiateMap(player.y, player.x);
  buildBoardDOM();
  renderBoard();
  renderHUD();
})();