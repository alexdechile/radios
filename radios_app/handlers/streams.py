"""Proxy, healthcheck y metadata ICY."""
from __future__ import annotations

import html
import sys

import concurrent.futures
import json
import re
import socket
import ssl
import time
import unicodedata
import urllib.parse
import urllib.request

from radios_app.storage import open_db


# Leading broadcaster marketing phrases (e.g. "Now on radio...") that should be
# stripped from stream titles so only the actual song name is shown.
# Layout matched: <phrase> [optional "<station>":] <song>
_STREAM_TITLE_FILLER_RE = re.compile(
    r"^(?:"
    r"now\s+(?:on\s+)?(?:air|radio)"
    r"|now\s+playing(?:\s+on\s+(?:air|radio|fm))?"
    r"|currently\s+(?:playing\s+)?(?:on\s+)?(?:air|radio|fm)"
    r"|playing\s+(?:right\s+now\s+)?(?:live\s+)?(?:on\s+)?(?:the\s+)?(?:air|radio|fm)"
    r"|live\s+(?:now\s+)?(?:on|at)\s+(?:the\s+)?(?:air|radio)"
    r"|you'?re\s+(?:now\s+)?(?:listening|hearing)\s+(?:to\s+)?(?:the\s+)?(?:air|radio)"
    r"|listening\s+(?:to\s+)?(?:the\s+)?(?:air|radio)"
    r"|en\s+vivo(?:\s+en)?\s+(?:la\s+|una\s+)?(?:radio|emisora)"
    r"|est[áa]s\s+escuchando\s+(?:la\s+)?(?:radio|emisora)"
    r")"
    r"(?:\s*[^:\-–—…|;]{1,24}\s*:)?",
    re.IGNORECASE,
)


class StreamsMixin:
    def handle_nowplaying_fragment(self):
        """HTMX endpoint: returns an HTML fragment for the 'now playing' bar.
        Polling-friendly — HTMX calls this every 15s and swaps innerHTML.
        """
        parsed_path = urllib.parse.urlparse(self.path)
        query_params = urllib.parse.parse_qs(parsed_path.query)
        target_url = query_params.get("url", [""])[0]
        station_name = query_params.get("name", ["Radio"])[0]
        station_favicon = query_params.get("favicon", [""])[0]

        if target_url and not self._is_public_http_url(target_url):
            self.send_json({"error": "URL not allowed"}, 403)
            return

        title = None

        if target_url:
            # 1) Try ICY peek
            try:
                title = self._peek_icy_metadata(target_url)
            except Exception:
                pass

            # 2) Fallback to HTTP endpoints
            if not title:
                try:
                    parsed = urllib.parse.urlparse(target_url)
                    base = f"{parsed.scheme}://{parsed.netloc}"
                    for ep in [
                        "/7.html",
                        "/currentsong",
                        "/stats?json=1",
                        "/status.xsl",
                    ]:
                        try:
                            req = urllib.request.Request(
                                base + ep,
                                headers={
                                    "User-Agent": "RadiosApp/1.0",
                                    "Icy-MetaData": "1",
                                },
                            )
                            with urllib.request.urlopen(req, timeout=5) as resp:
                                body = (
                                    resp.read()
                                    .decode("utf-8", errors="replace")
                                    .strip()
                                )
                            t = self._parse_metadata(body, ep)
                            if t:
                                title = t
                                break
                        except Exception:
                            continue
                except Exception:
                    pass

        # Build favicon img tag if available
        favicon_html = ""
        if station_favicon:
            fav_parsed = urllib.parse.urlparse(station_favicon)
            if fav_parsed.scheme in ("http", "https") and fav_parsed.netloc:
                safe_favicon = html.escape(station_favicon, quote=True)
                favicon_html = f'<img class="htmx-np-favicon" src="{safe_favicon}" alt="" onerror="this.style.display=\'none\'">'

        # Music note pulse animation — always shown
        pulse_html = '<span class="htmx-np-pulse">&#9835;</span>'

        if title:
            # Clean up marketing prefixes ("Now on radio...") and artifacts
            title = self._clean_stream_title(title)

        if title:
            html_fragment = f"""<div class="htmx-np-inner htmx-np-active" title="Toca para ver info detallada">
  {pulse_html}
  {favicon_html}
  <div class="htmx-np-texts">
    <span class="htmx-np-station"><i class="fas fa-radio"></i> {html.escape(station_name, quote=True)}</span>
    <span class="htmx-np-title"><i class="fas fa-music"></i> {html.escape(title, quote=True)}</span>
    <span class="htmx-np-subtitle"><i class="fas fa-circle-info"></i> Toca para ver metadatos y detalles</span>
  </div>
  <button type="button" class="htmx-np-info-btn" data-song-info title="Ver canción" aria-label="Ver canción">
    <i class="fas fa-circle-info"></i>
  </button>
  <span class="htmx-np-live">LIVE</span>
</div>"""
        elif target_url:
            html_fragment = f"""<div class="htmx-np-inner htmx-np-waiting" title="Sintonizando radio">
  {pulse_html}
  {favicon_html}
  <div class="htmx-np-texts">
    <span class="htmx-np-station"><i class="fas fa-radio"></i> {html.escape(station_name, quote=True)}</span>
    <span class="htmx-np-title htmx-np-dim"><i class="fas fa-spinner fa-spin"></i> Sintonizando transmisión...</span>
    <span class="htmx-np-subtitle">Conectando al servidor de audio</span>
  </div>
  <button type="button" class="htmx-np-info-btn" data-song-info title="Ver canción" aria-label="Ver canción">
    <i class="fas fa-circle-info"></i>
  </button>
  <span class="htmx-np-live htmx-np-live-dim">LIVE</span>
</div>"""
        else:
            html_fragment = """<div class="htmx-np-inner htmx-np-idle">
  <span class="htmx-np-pulse">&#9835;</span>
  <div class="htmx-np-texts">
    <span class="htmx-np-station">Radios App</span>
    <span class="htmx-np-title">Selecciona una emisora para comenzar</span>
    <span class="htmx-np-subtitle"><i class="fas fa-sparkles"></i> Transmisión en vivo y metadatos</span>
  </div>
  <button type="button" class="htmx-np-info-btn" data-song-info title="Ver canción" aria-label="Ver canción">
    <i class="fas fa-circle-info"></i>
  </button>
</div>"""

        body = html_fragment.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _resolve_nowplaying_title(self, target_url: str) -> tuple[str | None, str | None]:
        """Resuelve el título actual de un stream vía ICY peek o endpoints HTTP comunes."""
        if not target_url or not self._is_public_http_url(target_url):
            return None, None

        # 1) Try ICY peek (most reliable for SHOUTcast/Icecast)
        try:
            title = self._peek_icy_metadata(target_url)
            title = self._clean_stream_title(title)
            if title:
                return title, "icy_peek"
        except Exception as e:
            print(f"[NOWPLAYING] ICY peek error for {target_url}: {e}", file=sys.stderr)

        # 2) Try common HTTP metadata endpoints
        try:
            parsed = urllib.parse.urlparse(target_url)
            base = f"{parsed.scheme}://{parsed.netloc}"
        except Exception:
            return None, None

        endpoints = [
            "/7.html",
            "/currentsong",
            "/stats?json=1",
            "/status.xsl",
        ]

        for ep in endpoints:
            try:
                url = base + ep
                req = urllib.request.Request(
                    url,
                    headers={
                        "User-Agent": "RadiosApp/1.0",
                        "Icy-MetaData": "1",
                    },
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    body = resp.read().decode("utf-8", errors="replace").strip()

                title = self._parse_metadata(body, ep)
                title = self._clean_stream_title(title)
                if title:
                    return title, ep
            except Exception:
                continue

        return None, None

    def handle_nowplaying(self):
        parsed_path = urllib.parse.urlparse(self.path)
        query_params = urllib.parse.parse_qs(parsed_path.query)
        target_url = query_params.get("url", [""])[0]

        if not target_url:
            self.send_json({"title": None, "error": "Missing url parameter"})
            return
        if not self._is_public_http_url(target_url):
            self.send_json({"title": None, "error": "URL not allowed"}, 403)
            return

        title, source = self._resolve_nowplaying_title(target_url)
        if title:
            self.send_json({"title": title, "source": source})
        else:
            self.send_json({"title": None})

    @staticmethod
    def _normalize_similarity_text(value: str) -> str:
        text = unicodedata.normalize("NFKD", str(value or ""))
        text = "".join(ch for ch in text if not unicodedata.combining(ch))
        return text.lower().strip()

    @classmethod
    def _tokenize_tags(cls, tags_str: str) -> set[str]:
        norm = cls._normalize_similarity_text(tags_str)
        if not norm:
            return set()
        stop = {"radio", "fm", "am", "music", "musica", "online", "live", "stream", "hd", "aac", "mp3"}
        parts = re.split(r"[,;/|]+", norm)
        tokens: set[str] = set()
        for part in parts:
            cleaned = re.sub(r"[^\w\s+-]", " ", part).strip()
            if not cleaned:
                continue
            if cleaned not in stop and len(cleaned) >= 2:
                tokens.add(cleaned)
            for word in cleaned.split():
                if word not in stop and len(word) >= 3:
                    tokens.add(word)
        return tokens

    @classmethod
    def _tokenize_name(cls, name_str: str) -> set[str]:
        norm = cls._normalize_similarity_text(name_str)
        stop = {
            "radio", "fm", "am", "hd", "aac", "mp3", "live", "online",
            "stream", "stereo", "somafm", "the", "and", "los", "las",
            "del", "con", "por", "para", "128k", "64k", "320k",
        }
        words = re.findall(r"[a-z0-9]{3,}", norm)
        return {w for w in words if w not in stop and not w.isdigit()}

    def handle_curated_similar_nowplaying(self):
        """Encuentra la radio curada más parecida a la actual y consulta qué está tocando."""
        parsed_path = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed_path.query)
        cur_uuid = params.get("uuid", [""])[0].strip()
        cur_url = params.get("url", [""])[0].strip()
        cur_name = params.get("name", [""])[0].strip()
        cur_tags = params.get("tags", [""])[0].strip()
        cur_country = params.get("country", [""])[0].strip()
        cur_language = params.get("language", [""])[0].strip()

        try:
            conn = open_db()
            c = conn.cursor()
            c.execute(
                """
                SELECT uuid, name, url, favicon, tags, country, language, is_featured, position
                FROM curated_radios
                ORDER BY position ASC, created_at ASC
                """
            )
            columns = [d[0] for d in c.description]
            rows = [dict(zip(columns, r)) for r in c.fetchall()]
            conn.close()
        except Exception as e:
            self.send_json({"error": str(e)}, 500)
            return

        if not rows:
            self.send_json({"station": None, "reason": "No hay radios curadas registradas."})
            return

        # Enrich source metadata if the current station is already in curated_radios
        for row in rows:
            if (cur_uuid and row.get("uuid") == cur_uuid) or (cur_url and row.get("url") == cur_url):
                cur_name = cur_name or row.get("name", "")
                cur_tags = cur_tags or row.get("tags", "")
                cur_country = cur_country or row.get("country", "")
                cur_language = cur_language or row.get("language", "")
                break

        src_tags = self._tokenize_tags(cur_tags)
        src_name = self._tokenize_name(cur_name)
        src_country = self._normalize_similarity_text(cur_country)
        src_lang = self._normalize_similarity_text(cur_language)

        candidates = []
        for row in rows:
            if cur_uuid and row.get("uuid") == cur_uuid:
                continue
            if cur_url and row.get("url") == cur_url:
                continue

            cand_tags = self._tokenize_tags(row.get("tags", ""))
            cand_name = self._tokenize_name(row.get("name", ""))
            cand_country = self._normalize_similarity_text(row.get("country", ""))
            cand_lang = self._normalize_similarity_text(row.get("language", ""))

            shared_tags = sorted(src_tags & cand_tags)
            shared_name = sorted(src_name & cand_name)

            tag_score = 0.0
            if src_tags and cand_tags:
                tag_score = len(shared_tags) / len(src_tags | cand_tags)

            name_score = 0.0
            if src_name and cand_name:
                name_score = len(shared_name) / len(src_name | cand_name)

            lang_score = 1.0 if (src_lang and cand_lang and src_lang == cand_lang) else 0.0
            country_score = 1.0 if (src_country and cand_country and src_country == cand_country) else 0.0
            featured_bonus = 0.03 if row.get("is_featured") else 0.0

            total_score = (
                tag_score * 0.60
                + name_score * 0.20
                + lang_score * 0.10
                + country_score * 0.10
                + featured_bonus
            )

            reasons = []
            if shared_tags:
                reasons.append(f"Estilo similar: {', '.join(shared_tags[:3])}")
            elif shared_name:
                reasons.append(f"Temática afín: {', '.join(shared_name[:2])}")
            if country_score > 0:
                reasons.append(f"Mismo país ({row.get('country')})")
            if lang_score > 0:
                reasons.append(f"Mismo idioma ({row.get('language')})")

            candidates.append(
                {
                    "row": row,
                    "score": round(total_score, 3),
                    "matched_tags": shared_tags[:4],
                    "match_reason": " · ".join(reasons) if reasons else "Sugerencia de tu lista curada",
                }
            )

        if not candidates:
            self.send_json({"station": None, "reason": "No hay otra radio curada para comparar."})
            return

        candidates.sort(key=lambda item: (-item["score"], int(item["row"].get("position") or 0)))
        best = candidates[0]
        best_station = best["row"]

        now_title, now_source = self._resolve_nowplaying_title(best_station.get("url", ""))

        self.send_json(
            {
                "station": {
                    "uuid": best_station.get("uuid", ""),
                    "name": best_station.get("name", ""),
                    "url": best_station.get("url", ""),
                    "favicon": best_station.get("favicon", ""),
                    "tags": best_station.get("tags", ""),
                    "country": best_station.get("country", ""),
                    "language": best_station.get("language", ""),
                },
                "score": best["score"],
                "matched_tags": best["matched_tags"],
                "match_reason": best["match_reason"],
                "now_playing": now_title,
                "now_playing_source": now_source,
            }
        )

    def _fetch_radiobrowser_candidates(self, query_params: dict[str, str], limit: int = 15) -> list[dict]:
        """Consulta Radio-Browser para obtener emisoras candidatas por nombre o tag."""
        mirrors = [
            "https://de1.api.radio-browser.info",
            "https://fi1.api.radio-browser.info",
            "https://all.api.radio-browser.info",
        ]
        qs = urllib.parse.urlencode({**query_params, "hidebroken": "true", "order": "clickcount", "reverse": "true", "limit": str(limit)})
        for base in mirrors:
            try:
                req = urllib.request.Request(
                    f"{base}/json/stations/search?{qs}",
                    headers={"User-Agent": "RadiosApp/1.0"},
                )
                with urllib.request.urlopen(req, timeout=4) as resp:
                    data = json.loads(resp.read().decode("utf-8", errors="replace"))
                    if isinstance(data, list):
                        return data
            except Exception:
                continue
        return []

    def handle_live_song_search(self):
        """Escanea en paralelo streams curados + Radio-Browser buscando qué está sonando."""
        parsed_path = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed_path.query)
        raw_query = params.get("q", [""])[0].strip()
        tags_hint = params.get("tags", [""])[0].strip()
        exclude_url = params.get("exclude_url", [""])[0].strip()

        if len(raw_query) < 2:
            self.send_json({"error": "Ingresa al menos 2 caracteres para buscar."}, 400)
            return

        norm_query = self._normalize_similarity_text(raw_query)
        query_tokens = [t for t in re.findall(r"[a-z0-9]{2,}", norm_query) if t not in {"the", "and", "los", "las", "del", "con"}]

        candidates_by_url: dict[str, dict] = {}

        def add_candidate(row: dict, is_curated: bool = False):
            url = (row.get("url_resolved") or row.get("url") or "").strip()
            if not url or url == exclude_url or url in candidates_by_url:
                return
            if not self._is_public_http_url(url):
                return
            candidates_by_url[url] = {
                "uuid": row.get("stationuuid") or row.get("uuid") or "",
                "name": (row.get("name") or "Radio").strip(),
                "url": url,
                "favicon": (row.get("favicon") or "").strip(),
                "tags": (row.get("tags") or "").strip(),
                "country": (row.get("country") or "").strip(),
                "curated": is_curated,
            }

        # 1) Curated stations whose name/tags match or as baseline
        try:
            conn = open_db()
            c = conn.cursor()
            c.execute("SELECT uuid, name, url, favicon, tags, country FROM curated_radios ORDER BY position ASC")
            cols = [d[0] for d in c.description]
            curated_rows = [dict(zip(cols, r)) for r in c.fetchall()]
            conn.close()
            for r in curated_rows:
                haystack = self._normalize_similarity_text(f"{r.get('name', '')} {r.get('tags', '')}")
                if any(tok in haystack for tok in query_tokens):
                    add_candidate(r, is_curated=True)
            for r in curated_rows[:6]:
                add_candidate(r, is_curated=True)
        except Exception:
            pass

        # 2) Radio-Browser by name (catches dedicated artist/theme stations)
        for st in self._fetch_radiobrowser_candidates({"name": raw_query}, limit=14):
            add_candidate(st, is_curated=False)

        # 3) Radio-Browser by tag (using first tag hint or query)
        tag_candidates = [t.strip() for t in tags_hint.split(",") if t.strip()]
        primary_tag = tag_candidates[0] if tag_candidates else raw_query.split()[0]
        if primary_tag and len(candidates_by_url) < 24:
            for st in self._fetch_radiobrowser_candidates({"tag": primary_tag}, limit=14):
                add_candidate(st, is_curated=False)

        scan_list = list(candidates_by_url.values())[:24]

        def probe_station(cand: dict) -> dict:
            now_title = None
            try:
                raw_title = self._peek_icy_metadata(cand["url"])
                now_title = self._clean_stream_title(raw_title)
            except Exception:
                now_title = None

            norm_now = self._normalize_similarity_text(now_title or "")
            norm_meta = self._normalize_similarity_text(f"{cand['name']} {cand['tags']}")

            exact_match = False
            if norm_now:
                if norm_query in norm_now or (query_tokens and all(tok in norm_now for tok in query_tokens[:2])):
                    exact_match = True

            station_match = bool(query_tokens and any(tok in norm_meta for tok in query_tokens))
            return {
                **cand,
                "now_playing": now_title,
                "exact_match": exact_match,
                "station_match": station_match,
            }

        results = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
            futures = [pool.submit(probe_station, c) for c in scan_list]
            for fut in concurrent.futures.as_completed(futures):
                try:
                    results.append(fut.result())
                except Exception:
                    continue

        results.sort(
            key=lambda item: (
                0 if item["exact_match"] else 1,
                0 if item["now_playing"] else 1,
                0 if item["station_match"] else 1,
                0 if item["curated"] else 1,
            )
        )

        # Keep top 12 meaningful results
        filtered = [r for r in results if r["exact_match"] or r["now_playing"] or r["station_match"]][:12]
        self.send_json(
            {
                "query": raw_query,
                "scanned": len(scan_list),
                "matches": filtered,
            }
        )

    def _parse_metadata(self, body, endpoint):
        if not body:
            return None

        try:
            if endpoint == "/7.html":
                # SHOUTcast /7.html wraps CSV in <html><body>...</body></html>
                raw_csv = body
                if "<" in raw_csv and ">" in raw_csv:
                    m_body = re.search(r"<body[^>]*>(.*?)</body>", raw_csv, re.IGNORECASE | re.DOTALL)
                    if not m_body:
                        return None
                    raw_csv = re.sub(r"<[^>]+>", "", m_body.group(1)).strip()
                # Format: listeners,status,peak,max,unique,bitrate,song_title (7 fields)
                # or simplified 4-field format: listeners,status,peak,song_title
                parts = raw_csv.split(",")
                if len(parts) >= 7 and all(p.strip().isdigit() for p in parts[:6]):
                    song = ",".join(parts[6:]).strip()
                    if song and song != "-":
                        return song
                if len(parts) >= 4:
                    song = ",".join(parts[3:]).strip()
                    if song and song != "-":
                        return song
                if len(parts) == 1 and raw_csv not in ("-", ""):
                    return raw_csv

            elif endpoint == "/currentsong":
                # Just raw song title
                if body and body != "-":
                    # Strip any HTML tags
                    clean = re.sub(r"<[^>]+>", "", body).strip()
                    return clean if clean else None

            elif endpoint == "/stats?json=1":
                # Icecast JSON stats
                data = json.loads(body)
                for key in ("title", "song_title", "current_song", "song"):
                    val = data.get(key)
                    if val and val != "-":
                        return val
                # Also check inside source (can be a dict for single mount or a list)
                sources = data.get("source", [])
                if isinstance(sources, dict):
                    sources = [sources]
                for src in sources:
                    for key in ("title", "song_title", "current_song", "song"):
                        val = src.get(key) if isinstance(src, dict) else None
                        if val and val != "-":
                            return val

            elif endpoint == "/status.xsl":
                # Try to find title in XML
                m = re.search(r"<title[^>]*>([^<]+)</title>", body, re.IGNORECASE)
                if m:
                    val = m.group(1).strip()
                    return val if val and val != "-" else None
                # Try song in the XML
                m = re.search(r"<song[^>]*>([^<]+)</song>", body, re.IGNORECASE)
                if m:
                    val = m.group(1).strip()
                    return val if val and val != "-" else None
        except Exception:
            return None

        return None

    @staticmethod
    def _extract_icy_stream_title(meta_str: str) -> str | None:
        """Extract StreamTitle value from an ICY metadata string without truncating
        on apostrophes inside song titles (e.g. "Don't Stop Me Now")."""
        if not meta_str:
            return None
        # Strip null padding that ICY 16-byte blocks always append
        cleaned = meta_str.split("\x00", 1)[0].strip()
        if not cleaned:
            return None

        # Primary: match up to the closing quote before the next ICY field (e.g. ;StreamUrl=') or end
        m = re.search(
            r"StreamTitle='(.*?)'(?:\s*;\s*[a-zA-Z_-]+\s*='|\s*;\s*$|$)",
            cleaned,
            re.IGNORECASE | re.DOTALL,
        )
        if m:
            title = m.group(1).strip()
            return title if title else None

        # Secondary: tolerate double-quoted StreamTitle="..."
        m_dq = re.search(
            r'StreamTitle="(.*?)"(?:\s*;\s*[a-zA-Z_-]+\s*="|\s*;\s*$|$)',
            cleaned,
            re.IGNORECASE | re.DOTALL,
        )
        if m_dq:
            title = m_dq.group(1).strip()
            return title if title else None

        # Last resort: only if StreamTitle='...' had no standard terminator
        m2 = re.search(r"StreamTitle='([^']*)'", cleaned, re.IGNORECASE)
        if m2:
            title = m2.group(1).strip()
            return title if title else None
        return None

    def _clean_stream_title(self, title):
        """Strip broadcaster marketing phrases (e.g. 'Now on radio...') and
        'StreamTitle=' artifacts from a stream title, keeping only the song
        name. Returns None when nothing meaningful remains."""
        if not title:
            return None
        t = str(title).split("\x00", 1)[0].strip()
        if not t:
            return None

        # Only unwrap StreamTitle=... if the raw string actually contains that wrapper
        if re.search(r"StreamTitle\s*=", t, re.IGNORECASE):
            extracted = self._extract_icy_stream_title(t)
            if extracted is not None:
                t = extracted
            else:
                t = re.sub(r"^StreamTitle\s*=\s*['\"]?", "", t, flags=re.IGNORECASE)
                t = re.sub(r"['\"]?\s*(?:;\s*[a-zA-Z_-]+\s*=.*|;\s*)$", "", t)

        # Unescape HTML entities (e.g. &amp; -> &, &#39; -> ') without truncating at ';'
        t = html.unescape(t)
        # Strip any remaining HTML tags
        t = re.sub(r"<[^>]+>", "", t)
        if not t.strip():
            return None
        t = _STREAM_TITLE_FILLER_RE.sub("", t)
        # Remove leading/trailing decorative noise while preserving internal punctuation and trailing abbreviations (e.g. U.S.A.)
        t = re.sub(r"^[\s:.;…•|·▶▷►♪♫♬\-–—]+", "", t)
        t = re.sub(r"[\s:;•|·▶▷►♪♫♬\-–—]+$", "", t)
        t = t.strip()
        return t if t else None

    def handle_healthcheck(self):
        parsed_path = urllib.parse.urlparse(self.path)
        query_params = urllib.parse.parse_qs(parsed_path.query)
        target_url = query_params.get("url", [""])[0]
        timeout = int(query_params.get("timeout", [5])[0])

        if not target_url:
            self.send_json({"healthy": False, "error": "Missing url parameter"}, 400)
            return
        if not self._is_public_http_url(target_url):
            self.send_json({"healthy": False, "error": "URL not allowed"}, 403)
            return

        start = time.time()

        # 1) Try urllib first
        try:
            req = urllib.request.Request(
                target_url,
                headers={
                    "User-Agent": "RadiosApp/1.0",
                    "Accept": "*/*",
                    "Icy-MetaData": "1",
                },
            )
            upstream = urllib.request.urlopen(req, timeout=timeout)
            if not self._is_public_http_url(upstream.geturl()):
                upstream.close()
                self.send_json({"healthy": False, "error": "URL not allowed"}, 403)
                return
            chunk = upstream.read(1024)
            upstream.close()
            elapsed = int((time.time() - start) * 1000)
            healthy = len(chunk) > 0
            self.send_json(
                {
                    "healthy": healthy,
                    "time_ms": elapsed,
                    "status": upstream.status if hasattr(upstream, "status") else 200,
                }
            )
            return
        except urllib.error.HTTPError as e:
            elapsed = int((time.time() - start) * 1000)
            self.send_json(
                {
                    "healthy": False,
                    "time_ms": elapsed,
                    "status": e.code,
                    "error": str(e.reason),
                }
            )
            return
        except Exception:
            pass  # Fall through to raw socket

        # 2) Raw socket fallback for ICY / problematic streams
        if not self._is_public_http_url(target_url):
            self.send_json({"healthy": False, "error": "URL not allowed"}, 403)
            return
        try:
            parsed = urllib.parse.urlparse(target_url)
            host = parsed.hostname
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            path = parsed.path or "/"
            if parsed.query:
                path += "?" + parsed.query

            sock = socket.create_connection((host, port), timeout=timeout)
            if parsed.scheme == "https":
                ctx = ssl.create_default_context()
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
                sock = ctx.wrap_socket(sock, server_hostname=host)

            request = (
                f"GET {path} HTTP/1.0\r\n"
                f"Host: {host}\r\n"
                f"User-Agent: RadiosApp/1.0\r\n"
                f"Icy-MetaData: 1\r\n"
                f"Accept: */*\r\n"
                f"\r\n"
            )
            sock.sendall(request.encode())

            # Read status line + headers
            data = b""
            deadline = time.time() + timeout
            while time.time() < deadline:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                data += chunk
                if b"\r\n\r\n" in data:
                    break

            sock.close()
            elapsed = int((time.time() - start) * 1000)
            healthy = len(data) > 0
            self.send_json(
                {
                    "healthy": healthy,
                    "time_ms": elapsed,
                }
            )
            return
        except Exception as e:
            elapsed = int((time.time() - start) * 1000)
            self.send_json(
                {
                    "healthy": False,
                    "time_ms": elapsed,
                    "error": str(e),
                }
            )
            return

    def _peek_icy_metadata(self, stream_url):
        """Quick peek at the stream for ICY metadata without proxying audio."""
        if not self._is_public_http_url(stream_url):
            return None

        parsed = urllib.parse.urlparse(stream_url)
        host = parsed.hostname
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        path = parsed.path or "/"
        if parsed.query:
            path += "?" + parsed.query

        s = socket.create_connection((host, port), timeout=8)
        try:
            if parsed.scheme == "https":
                import ssl

                ctx = ssl.create_default_context()
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
                s = ctx.wrap_socket(s, server_hostname=host)

            req = (
                f"GET {path} HTTP/1.0\r\n"
                f"Host: {host}\r\n"
                f"User-Agent: RadiosApp/1.0\r\n"
                f"Icy-MetaData: 1\r\n"
                f"Accept: */*\r\n"
                f"\r\n"
            )
            s.sendall(req.encode())

            # Read status + headers until blank line
            resp_raw = b""
            while True:
                chunk = s.recv(4096)
                if not chunk:
                    break
                resp_raw += chunk
                if b"\r\n\r\n" in resp_raw:
                    break

            header_part = resp_raw[: resp_raw.find(b"\r\n\r\n")]
            header_text = header_part.decode("utf-8", errors="replace")

            headers = {}
            for line in header_text.split("\r\n"):
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()

            meta_int = headers.get("icy-metaint")
            if not meta_int:
                return None

            meta_int = int(meta_int)

            # Skip audio data up to first metadata block, preserving any bytes
            # already buffered past meta_int in resp_raw.
            body_start = resp_raw.find(b"\r\n\r\n") + 4
            body_data = resp_raw[body_start:]
            if len(body_data) > meta_int:
                extra = body_data[meta_int:]
            else:
                extra = b""
                need_audio = meta_int - len(body_data)
                while need_audio > 0:
                    chunk = s.recv(min(need_audio, 8192))
                    if not chunk:
                        break
                    need_audio -= len(chunk)

            # Read metadata block length byte (from buffered extra bytes first)
            if extra:
                meta_len_byte = extra[:1]
                extra = extra[1:]
            else:
                meta_len_byte = s.recv(1)
            if not meta_len_byte:
                return None
            meta_block_size = meta_len_byte[0] * 16
            if meta_block_size == 0:
                return None

            # Read full metadata block (might come in buffered extra + multiple recv calls)
            meta_data = extra[:meta_block_size]
            while len(meta_data) < meta_block_size:
                chunk = s.recv(meta_block_size - len(meta_data))
                if not chunk:
                    break
                meta_data += chunk

            # Strip trailing ICY null padding and decode UTF-8 with Latin-1/CP1252 fallback
            meta_bytes = meta_data.split(b"\x00", 1)[0]
            try:
                meta_str = meta_bytes.decode("utf-8")
            except UnicodeDecodeError:
                meta_str = meta_bytes.decode("cp1252", errors="replace")

            return self._extract_icy_stream_title(meta_str)
        finally:
            try:
                s.close()
            except Exception:
                pass

    def handle_proxy(self):
        parsed_path = urllib.parse.urlparse(self.path)
        query_params = urllib.parse.parse_qs(parsed_path.query)
        target_url = query_params.get("url", [""])[0]

        if not target_url:
            self.send_json({"error": "Missing url parameter"}, 400)
            return
        if not self._is_public_http_url(target_url):
            self.send_json({"error": "URL not allowed"}, 403)
            return

        print(f"[PROXY] Fetching: {target_url}", file=sys.stderr)

        # Try urllib first; fall back to raw socket for ICY streams
        try:
            req = urllib.request.Request(
                target_url,
                headers={
                    "User-Agent": "RadiosApp/1.0",
                    "Icy-MetaData": "1",
                    "Accept": "*/*",
                },
            )

            upstream = urllib.request.urlopen(req, timeout=15)
            if not self._is_public_http_url(upstream.geturl()):
                upstream.close()
                self.send_json({"error": "Redirected URL not allowed"}, 403)
                return
            self._proxy_stream(upstream, target_url)
            return

        except urllib.error.HTTPError as e:
            print(
                f"[PROXY] HTTP Error {e.code} for {target_url}: {e.reason}",
                file=sys.stderr,
            )
            self.send_error(e.code, str(e))
            return
        except Exception as e:
            # Fall through to raw socket (handles ICY protocol)
            print(f"[PROXY] urllib failed, trying raw socket: {e}", file=sys.stderr)

        # Raw socket fallback for ICY / problematic streams
        if not self._is_public_http_url(target_url):
            self.send_json({"error": "URL not allowed"}, 403)
            return
        try:
            parsed = urllib.parse.urlparse(target_url)
            host = parsed.hostname
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            path = parsed.path or "/"
            if parsed.query:
                path += "?" + parsed.query

            sock = socket.create_connection((host, port), timeout=15)
            if parsed.scheme == "https":
                import ssl

                ctx = ssl.create_default_context()
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
                sock = ctx.wrap_socket(sock, server_hostname=host)

            request = (
                f"GET {path} HTTP/1.0\r\n"
                f"Host: {host}\r\n"
                f"User-Agent: RadiosApp/1.0\r\n"
                f"Icy-MetaData: 1\r\n"
                f"Accept: */*\r\n"
                f"\r\n"
            )
            sock.sendall(request.encode())

            # Read status line
            status_line = b""
            while not status_line.endswith(b"\r\n"):
                chunk = sock.recv(1)
                if not chunk:
                    break
                status_line += chunk

            status_str = status_line.decode("utf-8", errors="replace").strip()
            print(f"[PROXY] Raw socket status: {status_str}", file=sys.stderr)

            # Read headers until blank line
            headers_raw = b""
            while True:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                headers_raw += chunk
                if b"\r\n\r\n" in headers_raw:
                    break

            header_text = headers_raw.decode("utf-8", errors="replace")
            headers = {}
            for line in header_text.split("\r\n"):
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()

            ct = headers.get("content-type", "audio/mpeg")
            print(f"[PROXY] Raw socket Content-Type: {ct}", file=sys.stderr)

            self.send_response(200)
            self.send_header("Content-Type", ct)
            self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
            self.send_header("X-Accel-Buffering", "no")
            icy_br = headers.get("icy-br", "")
            if icy_br:
                self.send_header("icy-br", icy_br)
            icy_name = headers.get("icy-name", "")
            if icy_name:
                self.send_header("icy-name", icy_name)
            self.end_headers()

            # Body comes after headers (skip past the blank line)
            body_start = headers_raw.find(b"\r\n\r\n") + 4
            remaining = headers_raw[body_start:]

            bytes_sent = 0
            if remaining:
                try:
                    self.wfile.write(remaining)
                    self.wfile.flush()
                    bytes_sent += len(remaining)
                except (BrokenPipeError, ConnectionResetError, ConnectionError):
                    sock.close()
                    return

            try:
                sock.settimeout(10.0)
                while True:
                    try:
                        chunk = sock.recv(8192)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        self.wfile.flush()
                        bytes_sent += len(chunk)
                    except (BrokenPipeError, ConnectionResetError, ConnectionError):
                        break
            finally:
                try:
                    sock.close()
                except Exception:
                    pass

            print(f"[PROXY] Raw socket done: {bytes_sent} bytes", file=sys.stderr)

        except socket.timeout:
            print(f"[PROXY] Raw socket timeout for {target_url}", file=sys.stderr)
            self.send_error(504, "Upstream timed out")
        except Exception as e:
            print(f"[PROXY] Raw socket error for {target_url}: {e}", file=sys.stderr)
            self.send_error(502, f"Proxy error: {str(e)}")

    def _proxy_stream(self, upstream, target_url):
        ct = upstream.headers.get("Content-Type", "audio/mpeg")
        status = upstream.status
        print(f"[PROXY] urllib: Status={status} Content-Type={ct}", file=sys.stderr)

        self.send_response(200)
        self.send_header("Content-Type", ct)
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.send_header("X-Accel-Buffering", "no")

        icy_br = upstream.headers.get("icy-br", "")
        if icy_br:
            self.send_header("icy-br", icy_br)
        icy_name = upstream.headers.get("icy-name", "")
        if icy_name:
            self.send_header("icy-name", icy_name)

        self.end_headers()

        bytes_sent = 0
        try:
            while True:
                chunk = upstream.read(8192)
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                    self.wfile.flush()
                    bytes_sent += len(chunk)
                except (BrokenPipeError, ConnectionResetError, ConnectionError):
                    print(
                        f"[PROXY] Client disconnected after {bytes_sent} bytes",
                        file=sys.stderr,
                    )
                    break
        finally:
            try:
                upstream.close()
            except Exception:
                pass

        print(f"[PROXY] urllib done: {bytes_sent} bytes", file=sys.stderr)
