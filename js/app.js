// ============================================================
// Anime Roulette — 核心应用逻辑
// ============================================================

// ── 海报图片加载器 (Jikan API + localStorage 缓存) ──
const ImageLoader = {
  _cache: null,
  _queue: [],
  _processing: false,
  _fetching: new Set(),

  init() {
    try {
      const raw = localStorage.getItem("anime_roulette_img");
      this._cache = raw ? new Map(JSON.parse(raw)) : new Map();
    } catch {
      this._cache = new Map();
    }
  },

  _persist() {
    try {
      localStorage.setItem(
        "anime_roulette_img",
        JSON.stringify([...this._cache])
      );
    } catch {
      /* quota exceeded, silently ignore */
    }
  },

  /** 同步获取已缓存的图片 URL */
  get(animeId) {
    return this._cache.get(animeId) || null;
  },

  /** 异步加载图片，完成后回调 onReady(url|null) */
  load(anime, onReady) {
    // 已缓存 → 立即回调
    if (this._cache.has(anime.id)) {
      onReady(this._cache.get(anime.id));
      return;
    }
    // 正在请求中 → 加入队列等待
    if (this._fetching.has(anime.id)) {
      this._queue.push({ id: anime.id, cb: onReady });
      return;
    }

    this._fetching.add(anime.id);
    this._queue.push({ id: anime.id, cb: onReady });
    this._drain();
  },

  async _drain() {
    if (this._processing) return;
    this._processing = true;

    while (this._queue.length > 0) {
      const { id, cb } = this._queue.shift();

      // 二次检查缓存（并发请求可能已填充）
      if (this._cache.has(id)) {
        cb(this._cache.get(id));
        continue;
      }

      const anime = ANIME_DATA.find((a) => a.id === id);
      if (!anime) {
        cb(null);
        continue;
      }

      try {
        const query = encodeURIComponent(anime.titleEn);
        const resp = await fetch(
          `https://api.jikan.moe/v4/anime?q=${query}&limit=1`
        );
        const json = await resp.json();
        const img =
          json?.data?.[0]?.images?.jpg?.large_image_url || null;
        if (img) {
          this._cache.set(id, img);
          this._persist();
        }
        cb(img);
      } catch {
        cb(null);
      }

      // Jikan 限制 ~3 req/s，留 400ms 间隔
      await new Promise((r) => setTimeout(r, 400));
    }

    this._processing = false;
    this._fetching.clear();
  },
};

// ── LocalStorage 管理 ──
const Storage = {
  _key: "anime_roulette",

  _load() {
    try {
      const raw = localStorage.getItem(this._key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },

  _save(data) {
    localStorage.setItem(this._key, JSON.stringify(data));
  },

  _default() {
    return { favorites: [], watched: [], notInterested: [], drawCount: 0 };
  },

  get() {
    return this._load() || this._default();
  },

  /** 收藏 */
  isFavorited(id) {
    return this.get().favorites.includes(id);
  },
  toggleFavorite(id) {
    const data = this.get();
    const idx = data.favorites.indexOf(id);
    idx >= 0 ? data.favorites.splice(idx, 1) : data.favorites.push(id);
    this._save(data);
    return idx < 0; // true = 已收藏, false = 已取消
  },

  /** 已看过 */
  isWatched(id) {
    return this.get().watched.includes(id);
  },
  addWatched(id) {
    const data = this.get();
    if (!data.watched.includes(id)) data.watched.push(id);
    this._save(data);
  },

  /** 不感兴趣 */
  isNotInterested(id) {
    return this.get().notInterested.includes(id);
  },
  addNotInterested(id) {
    const data = this.get();
    if (!data.notInterested.includes(id)) data.notInterested.push(id);
    this._save(data);
  },

  /** 抽取计数 */
  incrementDraw() {
    const data = this.get();
    data.drawCount++;
    this._save(data);
  },

  /** 统计 */
  getStats() {
    const d = this.get();
    return {
      drawCount: d.drawCount,
      favCount: d.favorites.length,
      excludeCount: d.watched.length + d.notInterested.length,
    };
  },

  /** 重置所有排除 */
  resetExcludes() {
    const data = this.get();
    data.watched = [];
    data.notInterested = [];
    this._save(data);
  },
};

// ── 应用状态 ──
const state = {
  selectedGenres: new Set(),
  currentAnime: null,
};

// ── DOM 引用 ──
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const dom = {
  resultCard: $("#resultCard"),
  rouletteBtn: $("#rouletteBtn"),
  genreTags: $("#genreTags"),
  favoritesGrid: $("#favoritesGrid"),
  noFavorites: $("#noFavorites"),
  drawCount: $("#drawCount"),
  favCount: $("#favCount"),
  excludeCount: $("#excludeCount"),
};

// ── 核心逻辑 ──

/** 计算当前可选的动漫池 */
function getAvailablePool() {
  return ANIME_DATA.filter((anime) => {
    if (Storage.isWatched(anime.id) || Storage.isNotInterested(anime.id))
      return false;
    if (state.selectedGenres.size === 0) return true;
    return anime.genres.some((g) => state.selectedGenres.has(g));
  });
}

/** 随机抽取 */
function randomPick() {
  const pool = getAvailablePool();
  if (pool.length === 0) return null;
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx];
}

// ── 渲染 ──

/** 创建海报元素（CSS 渐变 + 真实海报异步加载） */
function createPoster(anime, size = "large") {
  const poster = document.createElement("div");
  poster.className = `poster poster--${size}`;
  // 默认渐变背景
  poster.style.background = `linear-gradient(135deg, ${anime.posterGradient.join(", ")})`;

  // 同步检查缓存
  const cachedImg = ImageLoader.get(anime.id);
  if (cachedImg) {
    applyPosterImage(poster, cachedImg);
  } else {
    // 异步加载
    ImageLoader.load(anime, (imgUrl) => {
      if (imgUrl && poster.isConnected) {
        applyPosterImage(poster, imgUrl);
      }
    });
  }

  // 标题首字水印
  const water = document.createElement("span");
  water.className = "poster__watermark";
  water.textContent = anime.title[0];
  poster.appendChild(water);

  // 评分角标
  const badge = document.createElement("span");
  badge.className = "poster__rating";
  badge.textContent = `⭐ ${anime.rating}`;
  poster.appendChild(badge);

  return poster;
}

/** 将真实图片应用到海报元素 */
function applyPosterImage(poster, imgUrl) {
  poster.style.backgroundImage = `url(${imgUrl})`;
  poster.style.backgroundSize = "cover";
  poster.style.backgroundPosition = "center";
  poster.classList.add("poster--has-img");
}

/** 渲染随机结果卡片 */
function renderResultCard(anime) {
  dom.resultCard.innerHTML = "";

  // 海报
  const poster = createPoster(anime, "large");
  poster.classList.add("result-card__poster");

  // 信息区
  const info = document.createElement("div");
  info.className = "result-card__info";

  const title = document.createElement("h2");
  title.className = "result-card__title";
  title.textContent = anime.title;

  const titleEn = document.createElement("p");
  titleEn.className = "result-card__title-en";
  titleEn.textContent = anime.titleEn;

  const meta = document.createElement("div");
  meta.className = "result-card__meta";
  meta.innerHTML = `
    <span class="meta__year">📅 ${anime.year}</span>
    <span class="meta__rating">⭐ ${anime.rating}</span>
  `;

  const genreRow = document.createElement("div");
  genreRow.className = "result-card__genres";
  anime.genres.forEach((g) => {
    const tag = document.createElement("span");
    tag.className = "genre-tag genre-tag--small";
    tag.textContent = g;
    genreRow.appendChild(tag);
  });

  const synopsis = document.createElement("p");
  synopsis.className = "result-card__synopsis";
  synopsis.textContent = anime.synopsis;

  const reason = document.createElement("div");
  reason.className = "result-card__reason";
  reason.innerHTML = `<span class="reason__icon">💡</span> <span>${anime.reason}</span>`;

  // 操作按钮
  const actions = document.createElement("div");
  actions.className = "result-card__actions";

  const favBtn = document.createElement("button");
  const isFav = Storage.isFavorited(anime.id);
  favBtn.className = `action-btn action-btn--fav ${isFav ? "action-btn--active" : ""}`;
  favBtn.innerHTML = `${isFav ? "❤️" : "🤍"} ${isFav ? "已收藏" : "收藏"}`;
  favBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const added = Storage.toggleFavorite(anime.id);
    favBtn.innerHTML = added ? "❤️ 已收藏" : "🤍 收藏";
    favBtn.classList.toggle("action-btn--active", added);
    renderFavorites();
    renderStats();
  });

  const watchedBtn = document.createElement("button");
  watchedBtn.className = "action-btn action-btn--watched";
  watchedBtn.textContent = "✅ 看过";
  watchedBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    Storage.addWatched(anime.id);
    state.currentAnime = null;
    showEmptyState();
    animateRouletteBtn();
    renderStats();
  });

  const skipBtn = document.createElement("button");
  skipBtn.className = "action-btn action-btn--skip";
  skipBtn.textContent = "❌ 不感兴趣";
  skipBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    Storage.addNotInterested(anime.id);
    state.currentAnime = null;
    showEmptyState();
    animateRouletteBtn();
    renderStats();
  });

  actions.appendChild(favBtn);
  actions.appendChild(watchedBtn);
  actions.appendChild(skipBtn);

  info.appendChild(title);
  info.appendChild(titleEn);
  info.appendChild(meta);
  info.appendChild(genreRow);
  info.appendChild(synopsis);
  info.appendChild(reason);
  info.appendChild(actions);

  dom.resultCard.appendChild(poster);
  dom.resultCard.appendChild(info);
  dom.resultCard.classList.add("result-card--visible");
}

/** 显示空状态 */
function showEmptyState() {
  dom.resultCard.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">🎰</div>
      <p>点击下方按钮，发现你的下一部动漫</p>
    </div>
  `;
  dom.resultCard.classList.remove("result-card--visible");
}

/** 渲染类型筛选标签 */
function renderGenreTags() {
  dom.genreTags.innerHTML = "";
  ALL_GENRES.forEach((genre) => {
    const tag = document.createElement("button");
    tag.className = `genre-tag ${state.selectedGenres.has(genre) ? "genre-tag--active" : ""}`;
    tag.textContent = genre;
    tag.addEventListener("click", () => {
      if (state.selectedGenres.has(genre)) {
        state.selectedGenres.delete(genre);
      } else {
        state.selectedGenres.add(genre);
      }
      tag.classList.toggle("genre-tag--active");
      updatePoolInfo();
    });
    dom.genreTags.appendChild(tag);
  });
  updatePoolInfo();
}

/** 显示当前可选池数量 */
function updatePoolInfo() {
  const pool = getAvailablePool();
  const existing = dom.genreTags.querySelector(".pool-info");
  if (existing) existing.remove();

  const info = document.createElement("span");
  info.className = "pool-info";
  info.textContent = `可选 ${pool.length} 部`;
  dom.genreTags.appendChild(info);
}

/** 渲染收藏列表 */
function renderFavorites() {
  const favIds = Storage.get().favorites;
  if (favIds.length === 0) {
    dom.favoritesGrid.innerHTML = "";
    dom.noFavorites.style.display = "block";
    return;
  }
  dom.noFavorites.style.display = "none";
  dom.favoritesGrid.innerHTML = "";

  favIds.forEach((id) => {
    const anime = ANIME_DATA.find((a) => a.id === id);
    if (!anime) return;

    const card = document.createElement("div");
    card.className = "fav-card";
    card.addEventListener("click", () => {
      state.currentAnime = anime;
      renderResultCard(anime);
      dom.resultCard.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    const poster = createPoster(anime, "small");

    const body = document.createElement("div");
    body.className = "fav-card__body";
    body.innerHTML = `
      <h4 class="fav-card__title">${anime.title}</h4>
      <span class="fav-card__year">${anime.year}</span>
      <span class="fav-card__rating">⭐ ${anime.rating}</span>
    `;

    const removeBtn = document.createElement("button");
    removeBtn.className = "fav-card__remove";
    removeBtn.textContent = "✕";
    removeBtn.title = "取消收藏";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      Storage.toggleFavorite(id);
      renderFavorites();
      renderStats();
      if (state.currentAnime && state.currentAnime.id === id) {
        renderResultCard(state.currentAnime);
      }
    });

    card.appendChild(poster);
    card.appendChild(body);
    card.appendChild(removeBtn);
    dom.favoritesGrid.appendChild(card);
  });
}

/** 渲染统计 */
function renderStats() {
  const s = Storage.getStats();
  dom.drawCount.textContent = s.drawCount;
  dom.favCount.textContent = s.favCount;
  dom.excludeCount.textContent = s.excludeCount;
}

/** 按钮脉冲动画 */
function animateRouletteBtn() {
  dom.rouletteBtn.classList.remove("roulette-btn--pulse");
  void dom.rouletteBtn.offsetWidth; // reflow
  dom.rouletteBtn.classList.add("roulette-btn--pulse");
}

// ── 事件绑定 ──

dom.rouletteBtn.addEventListener("click", () => {
  const pool = getAvailablePool();
  if (pool.length === 0) {
    dom.resultCard.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">😅</div>
        <p>所有动漫都已被排除！</p>
        <button class="action-btn action-btn--fav" id="resetExcludes">🔄 重置排除列表</button>
      </div>
    `;
    dom.resultCard.classList.add("result-card--visible");
    $("#resetExcludes")?.addEventListener("click", () => {
      Storage.resetExcludes();
      state.currentAnime = null;
      showEmptyState();
      renderStats();
    });
    return;
  }

  const anime = randomPick();
  if (!anime) return;

  state.currentAnime = anime;
  Storage.incrementDraw();
  renderResultCard(anime);
  renderStats();

  dom.resultCard.scrollIntoView({ behavior: "smooth", block: "center" });
});

// ── 初始化 ──
function init() {
  ImageLoader.init();
  renderGenreTags();
  renderFavorites();
  renderStats();
  showEmptyState();
  document.body.classList.add("loaded");
}

document.addEventListener("DOMContentLoaded", init);
