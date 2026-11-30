(() => {
  "use strict";

  const SIZE = 8;
  const CANDIES = [
    { name: "pink" },
    { name: "blue" },
    { name: "yellow" },
    { name: "green" },
    { name: "purple" },
    { name: "orange" }
  ];
  const LEVELS = [
    { target: 1600, color: 1, collect: 16, moves: 24 },
    { target: 2100, color: 3, collect: 19, moves: 23 },
    { target: 2700, color: 4, collect: 22, moves: 22 },
    { target: 3300, color: 2, collect: 25, moves: 22 },
    { target: 4000, color: 0, collect: 28, moves: 21 }
  ];
  const $ = (selector) => document.querySelector(selector);
  const boardEl = $("#board");
  const overlay = $("#board-overlay");
  const cells = [];
  const DATABASE_NAME = "sugar-grove";
  const DATABASE_VERSION = 1;

  let board = [];
  let selected = null;
  let busy = false;
  let paused = false;
  let ended = false;
  let moves = 0;
  let score = 0;
  let collected = 0;
  let levelIndex = 0;
  let multiplayer = false;
  let activePlayer = 0;
  let playerScores = [0, 0];
  let gamesPlayed = Number(localStorage.getItem("sugarGroveGamesPlayed") || 0);
  let matchRecorded = false;
  let database = null;
  let boosterMode = null;
  let pointerStart = null;
  let dragTarget = null;
  let shuffleCount = 3;
  let hammerCount = 3;
  let rowCount = 2;
  let colorCount = 2;
  let soundEnabled = true;
  let audioContext = null;
  let best = Number(localStorage.getItem("sugarGroveBest") || 0);

  function openGameDatabase() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("IndexedDB is unavailable in this browser"));
        return;
      }
      const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("profiles")) db.createObjectStore("profiles", { keyPath: "id" });
        if (!db.objectStoreNames.contains("matches")) db.createObjectStore("matches", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not open the game database"));
      request.onblocked = () => reject(new Error("The game database upgrade is blocked by another tab"));
    });
  }

  function readRecord(store, id) {
    return new Promise((resolve, reject) => {
      const request = database.transaction(store, "readonly").objectStore(store).get(id);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("Could not read the game database"));
    });
  }

  function countRecords(store) {
    return new Promise((resolve, reject) => {
      const request = database.transaction(store, "readonly").objectStore(store).count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not count saved games"));
    });
  }

  function writeRecord(store, record) {
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(store, "readwrite");
      transaction.objectStore(store).put(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Could not save the game database"));
      transaction.onabort = () => reject(transaction.error || new Error("The game database save was aborted"));
    });
  }

  function persistProgress(progressLevel) {
    localStorage.setItem("sugarGroveBest", String(best));
    localStorage.setItem("sugarGroveGamesPlayed", String(gamesPlayed));
    if (!database) return;
    writeRecord("profiles", {
      id: "local-player",
      best,
      levelIndex: progressLevel === undefined ? levelIndex : progressLevel,
      multiplayer,
      gamesPlayed,
      updatedAt: new Date().toISOString()
    }).catch((error) => {
      console.error("Could not save game progress:", error);
      setStatus("Couldn't save progress to the local game database");
    });
  }

  function recordMatch(result) {
    if (matchRecorded) return;
    matchRecorded = true;
    gamesPlayed += 1;
    const finishedLevel = result === "won" ? Math.min(levelIndex + 1, 24) : levelIndex;
    persistProgress(finishedLevel);
    if (!database) return;
    writeRecord("matches", {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      result,
      level: levelIndex + 1,
      mode: multiplayer ? "two-player" : "solo",
      score,
      playerScores: playerScores.slice(),
      playedAt: new Date().toISOString()
    }).catch((error) => {
      console.error("Could not save match history:", error);
      setStatus("Couldn't save this match to the local game database");
    });
  }

  function level() {
    return LEVELS[levelIndex % LEVELS.length];
  }

  function randomCandy() {
    return Math.floor(Math.random() * CANDIES.length);
  }

  function createBoard() {
    board = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        let candy;
        do {
          candy = { type: randomCandy(), special: null };
        } while (
          (col >= 2 && board[row][col - 1].type === candy.type && board[row][col - 2].type === candy.type) ||
          (row >= 2 && board[row - 1][col].type === candy.type && board[row - 2][col].type === candy.type)
        );
        board[row][col] = candy;
      }
    }
    while (!hasPossibleMove()) {
      board = board.map((row) => row.map(() => ({ type: randomCandy(), special: null })));
      clearInitialMatches();
    }
    renderBoard();
  }

  function clearInitialMatches() {
    let matches = findMatches();
    while (matches.size) {
      for (const index of matches) {
        const row = Math.floor(index / SIZE);
        const col = index % SIZE;
        board[row][col] = { type: randomCandy(), special: null };
      }
      matches = findMatches();
    }
  }

  function renderBoard() {
    boardEl.replaceChildren();
    cells.length = 0;
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        const cell = document.createElement("button");
        cell.type = "button";
        cell.className = "candy";
        cell.dataset.row = String(row);
        cell.dataset.col = String(col);
        cell.setAttribute("role", "gridcell");
        cell.setAttribute("aria-label", `Row ${row + 1}, column ${col + 1}`);
        const art = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        art.classList.add("candy-art");
        art.setAttribute("viewBox", "0 0 64 64");
        art.setAttribute("aria-hidden", "true");
        const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
        art.append(use);
        cell.append(art);
        cell.addEventListener("click", onCellClick);
        cell.addEventListener("keydown", onCellKeyDown);
        cells.push(cell);
        boardEl.append(cell);
      }
    }
    paintBoard();
  }

  function paintBoard(animateFall) {
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        const cell = cells[row * SIZE + col];
        const candy = board[row][col];
        cell.className = "candy";
        cell.style.removeProperty("animation-delay");
        if (!candy) {
          cell.classList.add("empty");
          cell.setAttribute("aria-label", "Empty");
          continue;
        }
        cell.querySelector("use").setAttribute("href", `#sweet-${CANDIES[candy.type].name}`);
        if (candy.special) cell.classList.add(`special-${candy.special}`);
        if (animateFall) cell.classList.add("fall-in");
        if (selected && selected.row === row && selected.col === col) cell.classList.add("selected");
        const specialName = candy.special === "striped" ? ", striped sweet" : candy.special === "rainbow" ? ", color pop" : "";
        cell.setAttribute("aria-label", `${CANDIES[candy.type].name} sweet${specialName}, row ${row + 1}, column ${col + 1}`);
      }
    }
  }

  function findMatches() {
    const matches = new Set();
    const runs = [];
    for (let row = 0; row < SIZE; row += 1) {
      let start = 0;
      for (let col = 1; col <= SIZE; col += 1) {
        const previous = board[row][col - 1];
        const current = col < SIZE ? board[row][col] : null;
        if (previous && current && previous.type === current.type) continue;
        if (previous && col - start >= 3) runs.push(Array.from({ length: col - start }, (_, offset) => row * SIZE + start + offset));
        start = col;
      }
    }
    for (let col = 0; col < SIZE; col += 1) {
      let start = 0;
      for (let row = 1; row <= SIZE; row += 1) {
        const previous = board[row - 1][col];
        const current = row < SIZE ? board[row][col] : null;
        if (previous && current && previous.type === current.type) continue;
        if (previous && row - start >= 3) runs.push(Array.from({ length: row - start }, (_, offset) => (start + offset) * SIZE + col));
        start = row;
      }
    }
    for (const run of runs) for (const index of run) matches.add(index);
    return matches;
  }

  function hasPossibleMove() {
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        for (const [nextRow, nextCol] of [[row, col + 1], [row + 1, col]]) {
          if (nextRow >= SIZE || nextCol >= SIZE) continue;
          [board[row][col], board[nextRow][nextCol]] = [board[nextRow][nextCol], board[row][col]];
          const possible = findMatches().size > 0;
          [board[row][col], board[nextRow][nextCol]] = [board[nextRow][nextCol], board[row][col]];
          if (possible) return true;
        }
      }
    }
    return false;
  }

  function onCellKeyDown(event) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const row = Number(event.currentTarget.dataset.row);
    const col = Number(event.currentTarget.dataset.col);
    const delta = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
    const target = cells[(row + delta[0]) * SIZE + col + delta[1]];
    if (target) {
      event.currentTarget.click();
      target.click();
    }
  }

  async function onCellClick(event) {
    if (busy || paused || ended) return;
    const row = Number(event.currentTarget.dataset.row);
    const col = Number(event.currentTarget.dataset.col);
    if (boosterMode) {
      const mode = boosterMode;
      const index = row * SIZE + col;
      boosterMode = null;
      if (mode === "hammer") hammerCount -= 1;
      if (mode === "row") rowCount -= 1;
      if (mode === "color") colorCount -= 1;
      selected = null;
      busy = true;
      updateBoosters();
      if (mode === "hammer") {
        await clearCells(new Set([index]), true);
      } else if (mode === "row") {
        await clearCells(new Set(Array.from({ length: SIZE }, (_, colIndex) => row * SIZE + colIndex)), true);
      } else {
        const matches = new Set();
        addColorMatches(matches, board[row][col].type);
        await clearCells(matches, true);
      }
      await cascade();
      busy = false;
      checkEnd();
      updateBoosters();
      if (!ended) setStatus(multiplayer ? `Player ${activePlayer + 1}'s turn` : "Booster used! Keep matching.");
      return;
    }
    if (!selected) {
      selected = { row, col };
      paintBoard();
      return;
    }
    if (selected.row === row && selected.col === col) {
      selected = null;
      paintBoard();
      return;
    }
    if (Math.abs(selected.row - row) + Math.abs(selected.col - col) !== 1) {
      selected = { row, col };
      paintBoard();
      return;
    }
    const first = selected;
    selected = null;
    await attemptSwap(first, { row, col });
  }

  function getCandyCellAt(x, y) {
    const element = document.elementFromPoint(x, y);
    const cell = element && element.closest(".candy");
    return cell && boardEl.contains(cell) && !cell.classList.contains("empty") ? cell : null;
  }

  function clearDragStyle() {
    if (dragTarget) dragTarget.classList.remove("drag-target");
    if (pointerStart) cells[pointerStart.row * SIZE + pointerStart.col].classList.remove("dragging");
    dragTarget = null;
  }

  boardEl.addEventListener("pointerdown", (event) => {
    if (busy || paused || ended || (event.pointerType === "mouse" && event.button !== 0)) return;
    const cell = getCandyCellAt(event.clientX, event.clientY);
    if (!cell) return;
    pointerStart = {
      row: Number(cell.dataset.row),
      col: Number(cell.dataset.col),
      x: event.clientX,
      y: event.clientY,
      moved: false
    };
  });

  window.addEventListener("pointermove", (event) => {
    if (!pointerStart) return;
    const distance = Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y);
    if (distance > 7) {
      pointerStart.moved = true;
      cells[pointerStart.row * SIZE + pointerStart.col].classList.add("dragging");
    }
    const target = pointerStart.moved ? getCandyCellAt(event.clientX, event.clientY) : null;
    if (dragTarget && dragTarget !== target) dragTarget.classList.remove("drag-target");
    if (target && target.dataset.row + target.dataset.col !== `${pointerStart.row}${pointerStart.col}`) {
      target.classList.add("drag-target");
      dragTarget = target;
      setStatus("Let go to swap these sweets");
    } else {
      dragTarget = null;
    }
  });

  window.addEventListener("pointerup", (event) => {
    if (!pointerStart) return;
    const start = pointerStart;
    const moved = start.moved;
    const target = moved ? getCandyCellAt(event.clientX, event.clientY) : null;
    clearDragStyle();
    pointerStart = null;
    if (!moved || !target) return;
    const next = { row: Number(target.dataset.row), col: Number(target.dataset.col) };
    if (Math.abs(start.row - next.row) + Math.abs(start.col - next.col) === 1) {
      selected = null;
      attemptSwap(start, next);
    } else {
      setStatus("Drag a sweet to a neighboring spot");
    }
  });

  window.addEventListener("pointercancel", () => {
    clearDragStyle();
    pointerStart = null;
  });

  async function attemptSwap(first, second) {
    if (busy || paused || ended) return;
    busy = true;
    updateBoosters();
    const a = board[first.row][first.col];
    const b = board[second.row][second.col];
    board[first.row][first.col] = b;
    board[second.row][second.col] = a;
    paintBoard();
    await wait(120);
    const specialCombo = a.special || b.special;
    const matches = findMatches();
    if (!matches.size && !specialCombo) {
      board[first.row][first.col] = a;
      board[second.row][second.col] = b;
      paintBoard();
      setStatus("Those sweets don't quite match — try another swap");
      playTone(190, .07);
      await wait(180);
      busy = false;
      updateBoosters();
      return;
    }
    moves -= 1;
    updateStats();
    playTone(440, .08);
    if (a.special === "rainbow" && b.special === "rainbow") {
      await clearCells(new Set(board.flatMap((_, r) => board[r].map((__, c) => r * SIZE + c))), true);
    } else {
      if (a.special === "rainbow") addColorMatches(matches, b.type);
      if (b.special === "rainbow") addColorMatches(matches, a.type);
      if (a.special === "striped") addStripe(matches, first.row, first.col);
      if (b.special === "striped") addStripe(matches, second.row, second.col);
      await clearCells(matches, false, first, second);
    }
    await cascade();
    busy = false;
    checkEnd();
    if (!ended && multiplayer) {
      activePlayer = 1 - activePlayer;
      updateMatchup();
      setStatus(`Player ${activePlayer + 1}'s turn`);
    } else if (!ended) {
      setStatus("Nice match! Find your next move.");
    }
    updateBoosters();
  }

  function addColorMatches(matches, type) {
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        if (board[row][col] && board[row][col].type === type) matches.add(row * SIZE + col);
      }
    }
  }

  function addStripe(matches, row, col) {
    for (let index = 0; index < SIZE; index += 1) {
      matches.add(row * SIZE + index);
      matches.add(index * SIZE + col);
    }
  }

  function buildSpecials(matches, first, second) {
    const found = [];
    for (let row = 0; row < SIZE; row += 1) {
      let start = 0;
      for (let col = 1; col <= SIZE; col += 1) {
        const prev = board[row][col - 1];
        const current = col < SIZE ? board[row][col] : null;
        if (prev && current && prev.type === current.type && matches.has(row * SIZE + col - 1) && matches.has(row * SIZE + col)) continue;
        const indices = Array.from({ length: col - start }, (_, offset) => row * SIZE + start + offset).filter((index) => matches.has(index));
        if (indices.length >= 4) found.push({ indices, special: indices.length >= 5 ? "rainbow" : "striped" });
        start = col;
      }
    }
    for (let col = 0; col < SIZE; col += 1) {
      let start = 0;
      for (let row = 1; row <= SIZE; row += 1) {
        const prev = board[row - 1][col];
        const current = row < SIZE ? board[row][col] : null;
        if (prev && current && prev.type === current.type && matches.has((row - 1) * SIZE + col) && matches.has(row * SIZE + col)) continue;
        const indices = Array.from({ length: row - start }, (_, offset) => (start + offset) * SIZE + col).filter((index) => matches.has(index));
        if (indices.length >= 4) found.push({ indices, special: indices.length >= 5 ? "rainbow" : "striped" });
        start = row;
      }
    }
    for (const item of found) {
      const location = [first, second].filter(Boolean).find((spot) => item.indices.includes(spot.row * SIZE + spot.col));
      const index = location ? location.row * SIZE + location.col : item.indices[0];
      if (index !== undefined) {
        const row = Math.floor(index / SIZE);
        const col = index % SIZE;
        const candy = board[row][col];
        candy.special = item.special;
        matches.delete(index);
      }
    }
  }

  async function clearCells(matches, noSpecial, first, second) {
    if (!noSpecial) buildSpecials(matches, first, second);
    const expanded = new Set(matches);
    const queue = [...matches];
    while (queue.length) {
      const index = queue.pop();
      const row = Math.floor(index / SIZE);
      const col = index % SIZE;
      const candy = board[row][col];
      if (!candy || !candy.special) continue;
      const triggered = new Set();
      if (candy.special === "rainbow") addColorMatches(triggered, candy.type);
      if (candy.special === "striped") {
        for (let i = 0; i < SIZE; i += 1) {
          triggered.add(row * SIZE + i);
          triggered.add(i * SIZE + col);
        }
      }
      for (const next of triggered) {
        if (!expanded.has(next)) {
          expanded.add(next);
          queue.push(next);
        }
      }
    }
    const popped = [];
    for (const index of expanded) {
      const row = Math.floor(index / SIZE);
      const col = index % SIZE;
      const candy = board[row][col];
      if (!candy) continue;
      if (candy.type === level().color) collected += 1;
      cells[index].style.animationDelay = `${(index % SIZE) * 10}ms`;
      cells[index].classList.add("removing");
      popped.push(index);
      addScore(60);
    }
    updateStats();
    await wait(280);
    for (const index of popped) {
      board[Math.floor(index / SIZE)][index % SIZE] = null;
    }
    paintBoard();
    for (let col = 0; col < SIZE; col += 1) {
      let emptyRow = SIZE - 1;
      for (let row = SIZE - 1; row >= 0; row -= 1) {
        if (board[row][col]) {
          if (row !== emptyRow) {
            board[emptyRow][col] = board[row][col];
            board[row][col] = null;
          }
          emptyRow -= 1;
        }
      }
      for (let row = emptyRow; row >= 0; row -= 1) {
        board[row][col] = { type: randomCandy(), special: null };
      }
    }
    paintBoard(true);
    await wait(240);
  }

  async function cascade() {
    let matches = findMatches();
    let chain = 1;
    while (matches.size && chain < 15) {
      addScore(matches.size * 20 * chain);
      setStatus(chain > 1 ? `Lovely! A ${chain}× sweet cascade!` : "Lovely match!");
      await clearCells(matches, false);
      matches = findMatches();
      chain += 1;
    }
    if (!hasPossibleMove()) await reshuffleBoard();
    updateStats();
  }

  async function shuffleBoard(useBooster) {
    if (busy || paused || ended) return;
    if (useBooster) {
      if (!shuffleCount) return;
      shuffleCount -= 1;
    }
    busy = true;
    updateBoosters();
    await reshuffleBoard();
    busy = false;
    updateBoosters();
  }

  async function reshuffleBoard() {
    boardEl.classList.add("shuffling");
    const candies = board.flat().map((candy) => ({ ...candy }));
    for (let attempt = 0; attempt < 100; attempt += 1) {
      for (let i = candies.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [candies[i], candies[j]] = [candies[j], candies[i]];
      }
      board = Array.from({ length: SIZE }, (_, row) => candies.slice(row * SIZE, (row + 1) * SIZE));
      if (!findMatches().size && hasPossibleMove()) break;
    }
    paintBoard();
    await wait(420);
    boardEl.classList.remove("shuffling");
    if (!hasPossibleMove()) createBoard();
  }

  function showHint() {
    if (busy || paused || ended) return;
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        for (const [nextRow, nextCol] of [[row, col + 1], [row + 1, col]]) {
          if (nextRow >= SIZE || nextCol >= SIZE) continue;
          [board[row][col], board[nextRow][nextCol]] = [board[nextRow][nextCol], board[row][col]];
          const works = findMatches().size > 0;
          [board[row][col], board[nextRow][nextCol]] = [board[nextRow][nextCol], board[row][col]];
          if (works) {
            selected = { row, col };
            paintBoard();
            setStatus("A little sparkle here — try this swap!");
            window.setTimeout(() => {
              if (!busy && !paused) {
                selected = null;
                paintBoard();
              }
            }, 1200);
            return;
          }
        }
      }
    }
    shuffleBoard(false);
  }

  function updateStats() {
    if (score > best) {
      best = score;
      localStorage.setItem("sugarGroveBest", String(best));
    }
    $("#score").textContent = score.toLocaleString();
    const scoreElement = $("#score");
    scoreElement.classList.remove("score-pop");
    void scoreElement.offsetWidth;
    scoreElement.classList.add("score-pop");
    $("#best-score").textContent = best.toLocaleString();
    $("#moves-count").textContent = String(moves);
    $("#goal-count").innerHTML = `${collected} <span>/ ${level().collect}</span>`;
    $("#score-goal").textContent = level().target.toLocaleString();
    $("#level-number").textContent = String(levelIndex + 1).padStart(2, "0");
    $("#journey-label").textContent = `${levelIndex + 1} of 25`;
    $("#journey-progress").style.width = `${Math.max(4, (Math.min(levelIndex + 1, 25) / 25) * 100)}%`;
    $("#goal-icon").replaceChildren(createCandyArt(level().color));
    updateMatchup();
    persistProgress();
  }

  function addScore(points) {
    score += points;
    if (multiplayer) playerScores[activePlayer] += points;
  }

  function updateMatchup() {
    $("#matchup-bar").hidden = !multiplayer;
    $("#mode-button").textContent = multiplayer ? "2P" : "1P";
    $("#mode-button").setAttribute("aria-label", multiplayer ? "Switch to solo mode" : "Switch to two-player mode");
    $("#mode-button").title = multiplayer ? "Switch to solo mode" : "Switch to two-player pass-and-play";
    $("#player-one-score").textContent = playerScores[0].toLocaleString();
    $("#player-two-score").textContent = playerScores[1].toLocaleString();
    $("#player-one").classList.toggle("is-active", multiplayer && activePlayer === 0);
    $("#player-two").classList.toggle("is-active", multiplayer && activePlayer === 1);
  }

  function toggleGameMode() {
    if (busy || paused || ended) return;
    multiplayer = !multiplayer;
    startLevel(levelIndex);
    setStatus(multiplayer ? "Two-player pass-and-play started; this round restarted. Player 1 goes first." : "Solo mode — this round restarted.");
  }

  function createCandyArt(type) {
    const art = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    art.classList.add("candy-art");
    art.setAttribute("viewBox", "0 0 64 64");
    art.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#sweet-${CANDIES[type].name}`);
    art.append(use);
    return art;
  }

  function updateBoosters() {
    $("#shuffle-count").textContent = String(shuffleCount);
    $("#hammer-count").textContent = String(hammerCount);
    $("#row-count").textContent = String(rowCount);
    $("#color-count").textContent = String(colorCount);
    const disabled = busy || paused || ended;
    $("#shuffle-button").disabled = shuffleCount === 0 || disabled;
    $("#hammer-button").disabled = hammerCount === 0 || disabled;
    $("#row-button").disabled = rowCount === 0 || disabled;
    $("#color-button").disabled = colorCount === 0 || disabled;
    $("#hammer-button").classList.toggle("booster-active", boosterMode === "hammer");
    $("#row-button").classList.toggle("booster-active", boosterMode === "row");
    $("#color-button").classList.toggle("booster-active", boosterMode === "color");
  }

  function checkEnd() {
    if (collected >= level().collect && score >= level().target) {
      ended = true;
      best = Math.max(best, score);
      localStorage.setItem("sugarGroveBest", String(best));
      recordMatch("won");
      showOverlay("win");
      playTone(660, .12);
      return;
    }
    if (moves <= 0) {
      ended = true;
      recordMatch("out-of-moves");
      showOverlay("lose");
    }
  }

  function getWinningPlayer() {
    if (playerScores[0] === playerScores[1]) return -1;
    return playerScores[0] > playerScores[1] ? 0 : 1;
  }

  function showOverlay(kind) {
    overlay.hidden = false;
    const title = $("#overlay-title");
    const copy = $("#overlay-copy");
    const emoji = $("#overlay-emoji");
    const action = $("#overlay-action");
    const secondary = $("#overlay-secondary");
    document.body.classList.toggle("is-paused", kind === "pause");
    if (kind === "pause") {
      paused = true;
      emoji.textContent = "⏸";
      title.textContent = "Taking a tiny break?";
      copy.textContent = "Your sweets will be right here.";
      action.textContent = "Let’s play";
      secondary.textContent = "Start this level over";
      secondary.hidden = false;
    } else if (kind === "win") {
      emoji.textContent = "🌟";
      if (multiplayer) {
        const winner = getWinningPlayer();
        title.textContent = winner === -1 ? "It's a sweet tie!" : `Player ${winner + 1} wins!`;
        copy.textContent = `Player 1: ${playerScores[0].toLocaleString()} · Player 2: ${playerScores[1].toLocaleString()}.`;
      } else {
        title.textContent = "Sweet, sweet victory!";
        copy.textContent = `You gathered ${collected} drops and scored ${score.toLocaleString()} points.`;
      }
      action.textContent = "Next sweet level";
      secondary.hidden = true;
    } else {
      emoji.textContent = "🧁";
      if (multiplayer) {
        const winner = getWinningPlayer();
        title.textContent = winner === -1 ? "It's a sweet tie!" : `Player ${winner + 1} wins!`;
        copy.textContent = "Out of moves! " + `Player 1: ${playerScores[0].toLocaleString()} · Player 2: ${playerScores[1].toLocaleString()}.`;
      } else {
        title.textContent = "One more try?";
        copy.textContent = "Every sweet journey takes a few tries.";
      }
      action.textContent = "Try this level again";
      secondary.hidden = true;
    }
    updateBoosters();
  }

  function closeOverlay() {
    overlay.hidden = true;
    paused = false;
    document.body.classList.remove("is-paused");
    updateBoosters();
  }

  function startLevel(index) {
    levelIndex = index;
    selected = null;
    moves = level().moves;
    score = 0;
    collected = 0;
    activePlayer = 0;
    playerScores = [0, 0];
    ended = false;
    paused = false;
    matchRecorded = false;
    boosterMode = null;
    shuffleCount = 3;
    hammerCount = 3;
    rowCount = 2;
    colorCount = 2;
    overlay.hidden = true;
    document.body.classList.remove("is-paused");
    $("#level-number").textContent = String(levelIndex + 1).padStart(2, "0");
    const tag = document.querySelector(".level-tag");
    tag.textContent = ["SWEET START", "BERRY PATCH", "CANDY CLOUDS", "SUGAR BLOOM", "GUMDROP GARDEN"][levelIndex % 5];
    createBoard();
    updateMatchup();
    updateStats();
    updateBoosters();
    setStatus(multiplayer ? "Pass-and-play: Player 1 goes first." : "Find three sweets in a row");
  }

  function setStatus(message) {
    $("#game-status").textContent = message;
  }

  function playTone(frequency, duration) {
    if (!soundEnabled) return;
    try {
      audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)();
      if (audioContext.state === "suspended") audioContext.resume();
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(.035, audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(.001, audioContext.currentTime + duration);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start();
      oscillator.stop(audioContext.currentTime + duration);
    } catch (error) {
      setStatus("Audio is unavailable in this browser");
      soundEnabled = false;
      $("#sound-icon").textContent = "♪";
    }
  }

  function wait(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }

  $("#hint-button").addEventListener("click", showHint);
  $("#shuffle-button").addEventListener("click", () => shuffleBoard(true));
  function armBooster(mode, count) {
    if (busy || paused || ended || count <= 0) return;
    boosterMode = boosterMode === mode ? null : mode;
    selected = null;
    paintBoard();
    setStatus(boosterMode ? "Choose a sweet to use your booster" : "Find three sweets in a row");
    updateBoosters();
  }
  $("#hammer-button").addEventListener("click", () => armBooster("hammer", hammerCount));
  $("#row-button").addEventListener("click", () => armBooster("row", rowCount));
  $("#color-button").addEventListener("click", () => armBooster("color", colorCount));
  $("#pause-button").addEventListener("click", () => {
    if (!ended && !paused) showOverlay("pause");
  });
  $("#mode-button").addEventListener("click", toggleGameMode);
  $("#overlay-action").addEventListener("click", () => {
    if (paused) {
      closeOverlay();
    } else if (ended) {
      if (collected >= level().collect && score >= level().target) startLevel(Math.min(levelIndex + 1, 24));
      else startLevel(levelIndex);
    }
  });
  $("#overlay-secondary").addEventListener("click", () => startLevel(levelIndex));
  $("#help-button").addEventListener("click", () => {
    if (busy || ended) return;
    $("#overlay-emoji").textContent = "🍭";
    $("#overlay-title").textContent = "How to play";
    $("#overlay-copy").textContent = "Click neighboring sweets or drag one to swap. Match 3+ to reach both goals. Four makes a stripe; five makes a color pop. Sweet tap removes one, Row pop clears a row, and Color pop clears one color. Choose 2P for same-device pass-and-play; players alternate successful swaps.";
    $("#overlay-action").textContent = "Got it!";
    $("#overlay-secondary").hidden = true;
    overlay.hidden = false;
    paused = true;
    document.body.classList.add("is-paused");
    updateBoosters();
  });
  $("#sound-button").addEventListener("click", () => {
    soundEnabled = !soundEnabled;
    $("#sound-icon").textContent = soundEnabled ? "♫" : "♪";
    $("#sound-button").setAttribute("aria-label", soundEnabled ? "Turn sound off" : "Turn sound on");
    if (soundEnabled) playTone(520, .08);
  });
  function showStats() {
    if (busy || ended) return;
    $("#overlay-emoji").textContent = "🏆";
    $("#overlay-title").textContent = "Your sweet stats";
    $("#overlay-copy").textContent = `Best score: ${best.toLocaleString()}. Completed games: ${gamesPlayed}. You're on level ${levelIndex + 1} of 25.`;
    $("#overlay-action").textContent = "Back to the sweets";
    $("#overlay-secondary").hidden = true;
    overlay.hidden = false;
    paused = true;
    document.body.classList.add("is-paused");
    updateBoosters();
  }
  $("#levels-button").addEventListener("click", showStats);
  $("#stats-button").addEventListener("click", showStats);

  async function initializeGame() {
    try {
      database = await openGameDatabase();
      const saved = await readRecord("profiles", "local-player");
      if (saved) {
        best = Math.max(best, Number(saved.best) || 0);
        levelIndex = Math.max(0, Math.min(24, Number(saved.levelIndex) || 0));
        multiplayer = Boolean(saved.multiplayer);
      }
      gamesPlayed = Math.max(gamesPlayed, await countRecords("matches"));
    } catch (error) {
      console.error("The local game database is unavailable:", error);
    }
    $("#best-score").textContent = best.toLocaleString();
    startLevel(levelIndex);
    if (!database) setStatus("Database unavailable — progress is saved only in this browser");
  }

  initializeGame();
})();
