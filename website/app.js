(() => {
  "use strict";

  const REPO_OWNER = "hehewhy321-afk";
  const REPO_NAME = "cloudstream-desktop";
  const ANDROID_REPO_NAME = "openstream";
  const API_REPO = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}`;
  const API_RELEASES = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases?per_page=10`;
  const API_ANDROID_RELEASES = `https://api.github.com/repos/${REPO_OWNER}/${ANDROID_REPO_NAME}/releases?per_page=5`;
  const CACHE_KEY = "cs_desktop_site_gh_v2";
  const CACHE_TTL_MS = 5 * 60 * 1000;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function detectOS() {
    const uaDataPlatform = navigator.userAgentData && navigator.userAgentData.platform
      ? navigator.userAgentData.platform
      : "";
    const raw = `${uaDataPlatform} ${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase();
    if (raw.includes("android")) return "android";
    if (raw.includes("win")) return "windows";
    if (raw.includes("linux") || raw.includes("x11")) return "linux";
    return "other";
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "";
    const mb = bytes / (1024 * 1024);
    if (mb >= 1) return `${mb.toFixed(1)} MB`;
    const kb = bytes / 1024;
    return `${Math.round(kb)} KB`;
  }

  function formatCount(n) {
    if (!Number.isFinite(n)) return "\u2014";
    return n.toLocaleString("en-US");
  }

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  /* 1. Light / Dark Theme Toggle */
  function initTheme() {
    const root = document.documentElement;
    const toggle = $("#themeToggle");
    const sun = $("#themeIconSun");
    const moon = $("#themeIconMoon");
    const label = $("#themeToggleLabel");
    const metaTheme = $("#metaThemeColor");

    function applyTheme(theme) {
      const normalized = theme === "dark" ? "dark" : "light";
      root.dataset.theme = normalized;
      if (toggle) toggle.setAttribute("aria-pressed", String(normalized === "dark"));
      if (sun) sun.hidden = normalized !== "dark";
      if (moon) moon.hidden = normalized === "dark";
      if (label) label.textContent = normalized === "dark" ? "Light" : "Dark";
      if (metaTheme) {
        metaTheme.setAttribute("content", normalized === "dark" ? "#14171C" : "#F5B82E");
      }
    }

    applyTheme(root.dataset.theme || "light");

    if (toggle) {
      toggle.addEventListener("click", () => {
        const next = root.dataset.theme === "dark" ? "light" : "dark";
        applyTheme(next);
        try {
          localStorage.setItem("cs_site_theme", next);
        } catch (_) {
          /* ignore storage restrictions */
        }
      });
    }
  }

  /* 2. Fixed Top Navigation & Scroll Progress */
  function initNav() {
    const nav = $("#nav");
    const hero = $("#home");
    const bar = $("#readlineBar");
    const navToggle = $("#navToggle");
    const mobileNav = $("#mobileNav");

    function updateScroll() {
      const y = window.scrollY || window.pageYOffset || 0;
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      const pct = docHeight > 0 ? Math.min(100, Math.max(0, (y / docHeight) * 100)) : 0;
      if (bar) bar.style.width = `${pct.toFixed(2)}%`;

      if (nav && hero) {
        const threshold = Math.max(80, hero.offsetHeight - 90);
        nav.classList.toggle("solid", y >= threshold);
      }
    }

    window.addEventListener("scroll", updateScroll, { passive: true });
    window.addEventListener("resize", updateScroll, { passive: true });
    updateScroll();

    if (navToggle && mobileNav) {
      const closeMenu = () => {
        mobileNav.hidden = true;
        navToggle.setAttribute("aria-expanded", "false");
      };

      navToggle.addEventListener("click", () => {
        const nextOpen = mobileNav.hidden;
        mobileNav.hidden = !nextOpen;
        navToggle.setAttribute("aria-expanded", String(nextOpen));
      });

      $$("a", mobileNav).forEach((link) => {
        link.addEventListener("click", closeMenu);
      });

      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !mobileNav.hidden) {
          closeMenu();
          navToggle.focus();
        }
      });
    }

    const sectionLinks = $$(".nav-links a[href^='#']");
    const sections = sectionLinks
      .map((a) => $(a.getAttribute("href")))
      .filter(Boolean);

    if ("IntersectionObserver" in window && sections.length > 0) {
      const observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            const id = `#${entry.target.id}`;
            sectionLinks.forEach((link) => {
              if (link.getAttribute("href") === id) {
                link.setAttribute("aria-current", "true");
              } else {
                link.removeAttribute("aria-current");
              }
            });
          });
        },
        { rootMargin: "-35% 0px -55% 0px" }
      );

      sections.forEach((section) => observer.observe(section));
    }
  }

  /* 3. Installation Guide Tabs */
  function initTabs() {
    const tabs = $$('[role="tab"]');
    const panels = $$('[role="tabpanel"]');
    if (tabs.length === 0) return;

    function activateTab(tab, moveFocus = false) {
      const targetId = tab.getAttribute("aria-controls");
      tabs.forEach((btn) => {
        btn.setAttribute("aria-selected", String(btn === tab));
      });
      panels.forEach((panel) => {
        panel.hidden = panel.id !== targetId;
      });
      if (moveFocus) tab.focus();
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => activateTab(tab, false));
      tab.addEventListener("keydown", (event) => {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          activateTab(tabs[(index + 1) % tabs.length], true);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          activateTab(tabs[(index - 1 + tabs.length) % tabs.length], true);
        } else if (event.key === "Home") {
          event.preventDefault();
          activateTab(tabs[0], true);
        } else if (event.key === "End") {
          event.preventDefault();
          activateTab(tabs[tabs.length - 1], true);
        }
      });
    });
  }

  /* 4. Copy to Clipboard Buttons */
  function initCopyButtons() {
    $$(".copy-btn[data-copy]").forEach((btn) => {
      const originalText = btn.textContent;
      let timerId = null;

      btn.addEventListener("click", async () => {
        const text = btn.getAttribute("data-copy") || "";
        if (!text) return;

        let copied = false;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          try {
            await navigator.clipboard.writeText(text);
            copied = true;
          } catch (_) {
            copied = false;
          }
        }

        if (!copied) {
          const area = document.createElement("textarea");
          area.value = text;
          area.setAttribute("readonly", "");
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.appendChild(area);
          area.select();
          try {
            copied = document.execCommand("copy");
          } catch (_) {
            copied = false;
          }
          document.body.removeChild(area);
        }

        if (timerId) window.clearTimeout(timerId);
        btn.textContent = copied ? "Copied!" : "Copy failed";
        timerId = window.setTimeout(() => {
          btn.textContent = originalText;
        }, 1800);
      });
    });
  }

  /* 5. Safe Release Notes Renderer (No raw HTML injection) */
  function appendInlineMarkdown(parent, text) {
    const tokenPattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
    let lastIndex = 0;
    let match;

    while ((match = tokenPattern.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }
      const token = match[0];
      if (token.startsWith("`") && token.endsWith("`")) {
        const code = document.createElement("code");
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      } else if (token.startsWith("**") && token.endsWith("**")) {
        const strong = document.createElement("strong");
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      }
      lastIndex = tokenPattern.lastIndex;
    }

    if (lastIndex < text.length) {
      parent.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
  }

  function renderReleaseNotes(container, markdown, releaseUrl) {
    if (!container || !markdown || !markdown.trim()) return;

    const fragment = document.createDocumentFragment();
    const lines = markdown.replace(/\r\n/g, "\n").split("\n");
    let currentList = null;

    const flushList = () => {
      if (currentList) {
        fragment.appendChild(currentList);
        currentList = null;
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        flushList();
        continue;
      }

      if (line.startsWith("### ") || line.startsWith("## ")) {
        flushList();
        const heading = document.createElement("h3");
        appendInlineMarkdown(heading, line.replace(/^#{2,3}\s+/, ""));
        fragment.appendChild(heading);
      } else if (line.startsWith("- ") || line.startsWith("* ")) {
        if (!currentList) {
          currentList = document.createElement("ul");
        }
        const li = document.createElement("li");
        appendInlineMarkdown(li, line.slice(2));
        currentList.appendChild(li);
      } else {
        flushList();
        const p = document.createElement("p");
        appendInlineMarkdown(p, line);
        fragment.appendChild(p);
      }
    }

    flushList();

    if (releaseUrl) {
      const footerP = document.createElement("p");
      const link = document.createElement("a");
      link.href = releaseUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.style.textDecoration = "underline";
      link.textContent = "View full release notes on GitHub";
      footerP.appendChild(link);
      fragment.appendChild(footerP);
    }

    container.replaceChildren(fragment);
  }

  /* 6. Asset Classifier */
  function matchAssets(assets) {
    if (!Array.isArray(assets)) return {};
    const find = (predicate) => assets.find((a) => a && typeof a.name === "string" && predicate(a.name.toLowerCase()));

    return {
      "win-setup": find((n) => n.endsWith("-setup.exe") || (n.includes("setup") && n.endsWith(".exe"))),
      "win-portable": find((n) => n.includes("windows") && n.endsWith(".exe") && !n.includes("setup")),
      "win-msi": find((n) => n.endsWith(".msi")),
      "linux-appimage": find((n) => n.endsWith(".appimage")),
      "linux-deb": find((n) => n.endsWith(".deb")),
      sha: find((n) => n.includes("sha256")),
    };
  }

  function matchAndroidAssets(assets) {
    if (!Array.isArray(assets)) return {};
    const find = (predicate) => assets.find((a) => a && typeof a.name === "string" && predicate(a.name.toLowerCase()));
    return {
      "android-arm64": find((n) => n.endsWith(".apk") && n.includes("arm64-v8a")),
      "android-universal": find((n) => n.endsWith(".apk") && n.includes("universal")),
      "android-armv7": find((n) => n.endsWith(".apk") && (n.includes("armeabi-v7a") || n.includes("armv7"))),
      "android-x86_64": find((n) => n.endsWith(".apk") && n.includes("x86_64")),
      sha: find((n) => n.includes("sha256")),
    };
  }

  /* 7. OS-Aware Highlight & Live GitHub Hydration */
  function applyOSDefaults(os, matchedAssets, matchedAndroid) {
    const heroBtn = $("#heroPrimaryDownload");
    const heroLabel = $("#heroDownloadLabel");

    if (os === "android") {
      if (heroLabel) heroLabel.textContent = "Download Android APK";
      const arm64 = matchedAndroid && matchedAndroid["android-arm64"];
      if (heroBtn && arm64 && arm64.browser_download_url) {
        heroBtn.href = arm64.browser_download_url;
      } else if (heroBtn) {
        heroBtn.href = "#android";
      }
      const card = $('.dl-card[data-android-asset="android-arm64"]');
      if (card) card.classList.add("recommended");
    } else if (os === "windows") {
      if (heroLabel) heroLabel.textContent = "Download for Windows";
      const winSetup = matchedAssets && matchedAssets["win-setup"];
      if (heroBtn && winSetup && winSetup.browser_download_url) {
        heroBtn.href = winSetup.browser_download_url;
      }
      const card = $('.dl-card[data-asset-kind="win-setup"]');
      if (card) card.classList.add("recommended");
    } else if (os === "linux") {
      if (heroLabel) heroLabel.textContent = "Download for Linux";
      const appImage = matchedAssets && matchedAssets["linux-appimage"];
      if (heroBtn && appImage && appImage.browser_download_url) {
        heroBtn.href = appImage.browser_download_url;
      }
      const card = $('.dl-card[data-asset-kind="linux-appimage"]');
      if (card) card.classList.add("recommended");
    }
  }

  function applyAndroidGitHubData(releases) {
    if (!Array.isArray(releases) || releases.length === 0) return {};
    const latest = releases.find((r) => r && !r.draft) || releases[0];
    if (!latest) return {};

    const tag = latest.tag_name || "v2.3.0";
    const tagEl = $("#androidReleaseTag");
    const dateEl = $("#androidReleaseDate");
    const totalEl = $("#androidReleaseDownloads");
    const shaEl = $("#androidShaLink");

    if (tagEl) tagEl.textContent = tag;
    if (dateEl && latest.published_at) dateEl.textContent = formatDate(latest.published_at);

    const latestAssets = Array.isArray(latest.assets) ? latest.assets : [];
    const latestDownloads = latestAssets.reduce((sum, a) => sum + (a.download_count || 0), 0);
    if (totalEl && latestDownloads > 0) {
      totalEl.textContent = `${formatCount(latestDownloads)} downloads`;
    }

    const matched = matchAndroidAssets(latestAssets);
    if (shaEl && matched.sha && matched.sha.browser_download_url) {
      shaEl.href = matched.sha.browser_download_url;
    }

    Object.entries(matched).forEach(([kind, asset]) => {
      if (!asset || kind === "sha") return;
      const card = $(`.dl-card[data-android-asset="${kind}"]`);
      if (!card) return;
      const nameEl = $('[data-field="name"]', card);
      const sizeEl = $('[data-field="size"]', card);
      const dlEl = $('[data-field="downloads"]', card);
      const urlEl = $('[data-field="url"]', card);
      if (nameEl && asset.name) nameEl.textContent = asset.name;
      if (sizeEl && asset.size) sizeEl.textContent = formatBytes(asset.size);
      if (dlEl && typeof asset.download_count === "number") {
        const count = asset.download_count;
        dlEl.textContent = `${formatCount(count)} ${count === 1 ? "download" : "downloads"}`;
      }
      if (urlEl && asset.browser_download_url) {
        urlEl.href = asset.browser_download_url;
      }
    });

    return matched;
  }

  function applyGitHubData(repo, releases, androidReleases, os) {
    if (repo && typeof repo.stargazers_count === "number") {
      const stars = formatCount(repo.stargazers_count);
      const navStar = $("#navStarCount");
      const statStars = $("#statStars");
      if (navStar) navStar.textContent = stars;
      if (statStars) statStars.textContent = stars;
    }

    if (repo && repo.license && repo.license.spdx_id && repo.license.spdx_id !== "NOASSERTION") {
      const statLicense = $("#statLicense");
      if (statLicense) statLicense.textContent = repo.license.spdx_id;
    }

    const matchedAndroid = applyAndroidGitHubData(androidReleases);

    if (!Array.isArray(releases) || releases.length === 0) {
      applyOSDefaults(os, null, matchedAndroid);
      return;
    }

    const totalDownloads = releases.reduce((sum, rel) => {
      const assets = Array.isArray(rel && rel.assets) ? rel.assets : [];
      return sum + assets.reduce((acc, asset) => acc + (asset.download_count || 0), 0);
    }, 0);

    const latest = releases.find((r) => r && !r.draft) || releases[0];
    if (!latest) {
      applyOSDefaults(os, null, matchedAndroid);
      return;
    }

    const tag = latest.tag_name || "v0.3.1";
    const statDownloads = $("#statDownloads");
    const statVersion = $("#statVersion");
    const heroBadge = $("#heroVersionBadge");
    const frameLabel = $("#frameReleaseLabel");
    const dlTag = $("#dlReleaseTag");
    const dlDate = $("#dlReleaseDate");
    const dlTotal = $("#dlReleaseDownloads");
    const dlAll = $("#dlAllReleasesLink");
    const dlSha = $("#dlShaLink");
    const changelogVer = $("#changelogVersion");

    if (statDownloads && totalDownloads > 0) statDownloads.textContent = formatCount(totalDownloads);
    if (statVersion) statVersion.textContent = tag;
    if (heroBadge) heroBadge.textContent = tag;
    if (frameLabel) frameLabel.textContent = tag;
    if (dlTag) dlTag.textContent = tag;
    if (dlDate && latest.published_at) dlDate.textContent = formatDate(latest.published_at);
    if (changelogVer) changelogVer.textContent = tag;
    if (dlAll && latest.html_url) dlAll.href = latest.html_url;

    const latestAssets = Array.isArray(latest.assets) ? latest.assets : [];
    const latestDownloads = latestAssets.reduce((sum, a) => sum + (a.download_count || 0), 0);
    if (dlTotal && latestDownloads > 0) {
      dlTotal.textContent = `${formatCount(latestDownloads)} downloads`;
    }

    const matched = matchAssets(latestAssets);
    if (dlSha && matched.sha && matched.sha.browser_download_url) {
      dlSha.href = matched.sha.browser_download_url;
    }

    Object.entries(matched).forEach(([kind, asset]) => {
      if (!asset || kind === "sha") return;
      const card = $(`.dl-card[data-asset-kind="${kind}"]`);
      if (!card) return;

      const nameEl = $('[data-field="name"]', card);
      const sizeEl = $('[data-field="size"]', card);
      const dlEl = $('[data-field="downloads"]', card);
      const urlEl = $('[data-field="url"]', card);

      if (nameEl && asset.name) nameEl.textContent = asset.name;
      if (sizeEl && asset.size) sizeEl.textContent = formatBytes(asset.size);
      if (dlEl && typeof asset.download_count === "number") {
        const count = asset.download_count;
        dlEl.textContent = `${formatCount(count)} ${count === 1 ? "download" : "downloads"}`;
      }
      if (urlEl && asset.browser_download_url) {
        urlEl.href = asset.browser_download_url;
      }
    });

    const changelogBody = $("#changelogBody");
    if (changelogBody && latest.body) {
      renderReleaseNotes(changelogBody, latest.body, latest.html_url);
    }

    applyOSDefaults(os, matched, matchedAndroid);
  }

  async function fetchGitHubLive(os) {
    try {
      const cachedRaw = sessionStorage.getItem(CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
          applyGitHubData(cached.repo, cached.releases, cached.androidReleases, os);
          return;
        }
      }
    } catch (_) {
      /* ignore sessionStorage errors */
    }

    const headers = { Accept: "application/vnd.github+json" };
    const [repoRes, relRes, androidRes] = await Promise.allSettled([
      fetch(API_REPO, { headers }),
      fetch(API_RELEASES, { headers }),
      fetch(API_ANDROID_RELEASES, { headers }),
    ]);

    let repoData = null;
    let releasesData = null;
    let androidReleasesData = null;

    if (repoRes.status === "fulfilled" && repoRes.value.ok) {
      try {
        repoData = await repoRes.value.json();
      } catch (_) {
        repoData = null;
      }
    }

    if (relRes.status === "fulfilled" && relRes.value.ok) {
      try {
        releasesData = await relRes.value.json();
      } catch (_) {
        releasesData = null;
      }
    }

    if (androidRes.status === "fulfilled" && androidRes.value.ok) {
      try {
        androidReleasesData = await androidRes.value.json();
      } catch (_) {
        androidReleasesData = null;
      }
    }

    if (repoData || releasesData || androidReleasesData) {
      applyGitHubData(repoData, releasesData, androidReleasesData, os);
      try {
        sessionStorage.setItem(
          CACHE_KEY,
          JSON.stringify({
            ts: Date.now(),
            repo: repoData,
            releases: releasesData,
            androidReleases: androidReleasesData,
          })
        );
      } catch (_) {
        /* ignore sessionStorage quota errors */
      }
    } else {
      applyOSDefaults(os, null, null);
    }
  }

  /* Homepage Interactive Repositories Showcase */
  function escapeHtmlHome(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function initHomeRepos() {
    const grid = $("#homeReposGrid");
    const countEl = $("#homeRepoCount");
    const searchInput = $("#homeRepoSearch");
    const pills = $$("[data-home-repo-filter]");
    const catalog = Array.isArray(window.CS_REPOS_CATALOG) ? window.CS_REPOS_CATALOG : [];
    if (!grid || catalog.length === 0) return;

    const FEATURED_CODES = new Set(["raghav", "cspr", "megarepo", "phisherrepo", "csx", "cncv"]);
    let mode = "featured";
    let query = "";

    function pickList() {
      const q = query.trim().toLowerCase();
      if (q) {
        return catalog.filter((r) => {
          const hay = [
            r.name,
            r.description,
            r.shortcode,
            r.language,
            r.url,
            ...(r.badges || []),
            ...(r.extensions || []),
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(q);
        });
      }
      if (mode === "featured") {
        const picked = catalog.filter(
          (r) =>
            FEATURED_CODES.has((r.shortcode || "").toLowerCase()) ||
            r.name.toLowerCase().includes("hexated")
        );
        return picked.slice(0, 6);
      }
      if (mode === "active") {
        return catalog.filter((r) => !r.archived).slice(0, 12);
      }
      return catalog.slice(0, 12);
    }

    function renderHomeRepos() {
      const list = pickList();
      const q = query.trim().toLowerCase();
      const totalExts = catalog.reduce((s, r) => s + (r.extensionCount || 0), 0);

      if (countEl) {
        if (q) {
          countEl.textContent = `Found ${list.length} matching of ${catalog.length} repositories`;
        } else if (mode === "featured") {
          countEl.textContent = `Showing ${list.length} featured of ${catalog.length} repositories · ${totalExts} extensions`;
        } else if (mode === "active") {
          countEl.textContent = `Showing top ${list.length} working repositories of ${catalog.length}`;
        } else {
          countEl.textContent = `Showing top ${list.length} of ${catalog.length} repositories · ${totalExts} extensions`;
        }
      }

      if (list.length === 0) {
        grid.innerHTML = `<div class="hr-empty"><strong>No repositories matched "${escapeHtmlHome(query)}".</strong><br/>Try another name, shortcode, or extension.</div>`;
        return;
      }

      const showList = q ? list.slice(0, 12) : list;
      grid.innerHTML = showList
        .map((r) => {
          const badges = (r.badges || [])
            .map((b) => {
              const bl = b.toLowerCase();
              const cls =
                bl === "official" || bl === "default" || bl === "popular"
                  ? "hr-badge hr-badge-official"
                  : bl === "archived"
                  ? "hr-badge hr-badge-archived"
                  : "hr-badge hr-badge-working";
              return `<span class="${cls}">${escapeHtmlHome(b)}</span>`;
            })
            .join("");
          const langBadge = `<span class="hr-badge hr-badge-lang">${escapeHtmlHome(r.language)}</span>`;
          const codeBtn = r.shortcode
            ? `<button type="button" class="hr-code" data-home-copy="${escapeHtmlHome(r.shortcode)}" title="Copy shortcode">#${escapeHtmlHome(r.shortcode)}</button>`
            : "";

          const exts = r.extensions || [];
          const hasExtMatch = q && exts.some((e) => e.toLowerCase().includes(q));
          const extTags = exts
            .slice(0, 24)
            .map(
              (e) =>
                `<span class="hr-ext-tag${q && e.toLowerCase().includes(q) ? " is-match" : ""}">${escapeHtmlHome(e)}</span>`
            )
            .join("");
          const extraCount = exts.length > 24 ? `<span class="hr-ext-tag">+${exts.length - 24} more</span>` : "";

          return `
            <article class="hr-card${r.archived ? " is-archived" : ""}">
              <div>
                <div class="hr-top">
                  <div class="hr-badges">${badges}${langBadge}</div>
                  ${codeBtn}
                </div>
                <h3>${escapeHtmlHome(r.name)}</h3>
                <p class="hr-desc">${escapeHtmlHome(r.description || "Community CloudStream extension repository.")}</p>
                ${
                  exts.length > 0
                    ? `<details class="hr-exts"${hasExtMatch ? " open" : ""}>
                        <summary>&#9656; ${exts.length} included extensions</summary>
                        <div class="hr-ext-list">${extTags}${extraCount}</div>
                      </details>`
                    : ""
                }
              </div>
              <div class="hr-actions">
                <a href="${escapeHtmlHome(r.url)}" class="hr-btn-install" title="Open in CloudStream Desktop">Direct Install</a>
                <button type="button" class="hr-btn-ghost" data-home-copy="${escapeHtmlHome(r.url)}">Copy Link</button>
                <button type="button" class="hr-btn-ghost" data-home-copy="${escapeHtmlHome(r.rawUrl)}" title="Copy raw repo.json URL">Raw JSON</button>
                <a href="${escapeHtmlHome(r.hostUrl || r.rawUrl)}" target="_blank" rel="noopener noreferrer" class="hr-btn-ghost" title="Open source repository">&nearr;</a>
              </div>
            </article>
          `;
        })
        .join("");
    }

    if (searchInput) {
      searchInput.addEventListener("input", () => {
        query = searchInput.value;
        renderHomeRepos();
      });
    }

    pills.forEach((pill) => {
      pill.addEventListener("click", () => {
        mode = pill.dataset.homeRepoFilter || "featured";
        pills.forEach((b) => b.setAttribute("aria-pressed", String(b === pill)));
        renderHomeRepos();
      });
    });

    grid.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-home-copy]");
      if (!btn) return;
      const val = btn.dataset.homeCopy || "";
      const prev = btn.textContent;
      try {
        await navigator.clipboard.writeText(val);
      } catch (_) {
        const ta = document.createElement("textarea");
        ta.value = val;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      btn.textContent = "Copied!";
      setTimeout(() => {
        btn.textContent = prev;
      }, 1500);
    });

    renderHomeRepos();
  }

  function boot() {
    const os = detectOS();
    initTheme();
    initNav();
    initTabs();
    initCopyButtons();
    initHomeRepos();
    applyOSDefaults(os, null);
    fetchGitHubLive(os);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
