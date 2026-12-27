import { kidsGroups } from "../services/web-catalog.js";
import { render, renderMany } from "../utils/renderer.js";
import { installPageTransitions, navigateTo } from "../utils/navigation.js";
import { filterContentByProfile, getActiveProfile, isKidsProfile } from "../utils/profiles.js";
import { HeroSlider } from "../../components/home/hero.js?v=streaming-20260709a";
import Carousel from "../../components/home/carousel.js?v=streaming-20260709a";
import { escapeAttribute, escapeHtml } from "../utils/html.js";
import { getFavoriteMovies, toggleFavorite, withFavoriteState } from "../utils/favorites.js";
import { getContinueWatching as getProgressContinueWatching, withProgressState } from "../utils/progress.js";
import { movieImageUrl, seriesImageUrl, tmdbImageFallbackAttributes } from "../utils/tmdb-images.js";
import { getRecentlyAddedMovies, getMovies, getAvailableMovies } from "../services/web-catalog.js";
import { getRecentlyAddedSeries } from "../services/web-catalog.js";

let isBound = false;
let heroSliderTimer = null;

export default function HomePage() {
    installPageTransitions();
    if (isKidsProfile(getActiveProfile())) {
        renderKidsHome();
        bindKidsSurprise();
        if (!isBound) { bindMovieNavigation(); isBound = true; }
        return;
    }
    renderHero();
    renderCarousels();

    if (!isBound) {
        bindMovieNavigation();
        isBound = true;
    }
}

function renderKidsHome() {
    const movies = filterContentByProfile(withFavoriteState(withProgressState(getAvailableMovies())));
    const continueWatching = getProgressContinueWatching(movies);
    const favorites = getFavoriteMovies(movies);
    const recentSeries = filterContentByProfile(getRecentlyAddedSeries(12));
    const active = getActiveProfile(), little = active?.kidsPolicy?.variant === "little";
    const featured = movies.find(movie => movie.poster) || recentSeries[0];
    const categories = kidsGroups.filter(group => group.kind === "category");
    const characters = kidsGroups.filter(group => group.kind === "character");
    const groupMarkup = (title, items) => items.length ? `<section class="kids-discovery"><h2>${title}</h2><div class="kids-items">${items.map(group => `<a href="#kids-${escapeAttribute(group.id)}" data-kids-group="${escapeAttribute(group.id)}">${group.image ? `<img src="/${escapeAttribute(group.image)}" alt="">` : ""}<span>${escapeAttribute(group.name)}</span></a>`).join("")}</div></section>` : "";
    render("#hero", `<section class="hero kids-home-hero"><div class="hero__content">
        <h1 class="hero__title">Oi, ${escapeAttribute(active?.name || "Kids")}!</h1>
        ${featured ? `<p class="hero__description">${escapeAttribute(featured.title)}</p>` : ""}
        ${movies.length ? '<button class="button button--primary kids-surprise" type="button" data-kids-surprise>Surpreenda-me</button>' : ""}
        ${!featured ? '<p class="hero__description">Novas aventuras aparecem aqui quando um responsável libera títulos.</p>' : ""}
    </div></section>`);
    renderMany("#content", [
        groupMarkup("Personagens e universos", characters),
        ...(continueWatching.length ? [Carousel({ title: "Continuar a diversão", movies: continueWatching, variant: "wide" })] : []),
        ...(favorites.length ? [Carousel({ title: "Meus favoritos", movies: favorites, id: "favorites", variant: "poster" })] : []),
        groupMarkup("Categorias", categories),
        ...(movies.length ? [Carousel({ title: "Filmes", movies: little ? movies.slice(0, 8) : movies, variant: "poster" })] : []),
        ...(recentSeries.length ? [RecentSeriesSection(recentSeries)] : [])
    ].filter(Boolean));
    const openGroup = group => {
        if (!group) return;
        const films = group.items.filter(item => item.type === "movie");
        const shows = group.items.filter(item => item.type === "series");
        renderMany("#content", [
            `<section class="kids-discovery"><button type="button" data-kids-back>Voltar</button><h2>${escapeAttribute(group.name)}</h2></section>`,
            ...(films.length ? [Carousel({ title: "Filmes", movies: films, variant: "poster" })] : []),
            ...(shows.length ? [RecentSeriesSection(shows)] : [])
        ]);
        const back = document.querySelector("[data-kids-back]");
        back.onclick = () => {
            history.replaceState(null, "", location.pathname);
            renderKidsHome();
            bindKidsSurprise();
            document.querySelector(`[data-kids-group="${group.id}"]`)?.focus();
        };
        back.focus();
    };
    for (const link of document.querySelectorAll("[data-kids-group]")) link.addEventListener("click", event => {
        event.preventDefault();
        openGroup(kidsGroups.find(value => value.id === link.dataset.kidsGroup));
    });
    if (location.hash.startsWith("#kids-")) openGroup(kidsGroups.find(group => `#kids-${group.id}` === location.hash));
    window.lucide?.createIcons?.();
}

function bindKidsSurprise() {
    document.querySelector("[data-kids-surprise]")?.addEventListener("click", () => {
        const key = `brasa:surprise:${getActiveProfile()?.id || ""}`;
        const original = getAvailableMovies();
        const pool = original.filter(item => String(item.id) !== sessionStorage.getItem(key));
        const choices = pool.length ? pool : original;
        const selected = choices[Math.floor(Math.random() * choices.length)];
        if (!selected) return;
        sessionStorage.setItem(key, String(selected.id));
        navigateTo(`pages/movie.html?id=${encodeURIComponent(selected.id)}`);
    });
}

function renderHero() {
    stopHeroSlider();
    const recentMovies = filterContentByProfile(withFavoriteState(withProgressState(getRecentlyAddedMovies(4))));

    if (!recentMovies.length) {
        render("#hero", ProfileEmptyHero());
        return;
    }

    render("#hero", HeroSlider({ movies: recentMovies }));
    bindHeroSlider();
}

function bindHeroSlider() {
    const slider = document.querySelector("[data-hero-slider]");

    if (!slider) return;

    const slides = Array.from(slider.querySelectorAll("[data-hero-slide-panel]"));
    const dots = Array.from(slider.querySelectorAll("[data-hero-slide]"));

    if (slides.length < 2) return;

    let activeIndex = 0;
    const setActiveSlide = (nextIndex) => {
        activeIndex = (nextIndex + slides.length) % slides.length;
        slider.dataset.activeSlide = String(activeIndex);

        slides.forEach((slide, index) => {
            const active = index === activeIndex;
            slide.classList.toggle("is-active", active);
            slide.setAttribute("aria-hidden", active ? "false" : "true");
        });

        dots.forEach((dot, index) => {
            const active = index === activeIndex;
            dot.classList.toggle("is-active", active);
            dot.setAttribute("aria-pressed", active ? "true" : "false");
        });
    };

    const start = () => {
        stopHeroSlider();
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        heroSliderTimer = window.setInterval(() => setActiveSlide(activeIndex + 1), 6200);
    };

    dots.forEach((dot) => {
        dot.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            setActiveSlide(Number(dot.dataset.heroSlide || 0));
            start();
        });
    });

    slider.addEventListener("mouseenter", stopHeroSlider);
    slider.addEventListener("mouseleave", start);
    slider.addEventListener("focusin", stopHeroSlider);
    slider.addEventListener("focusout", start);
    start();
}

function stopHeroSlider() {
    if (!heroSliderTimer) return;
    window.clearInterval(heroSliderTimer);
    heroSliderTimer = null;
}

function renderCarousels() {
    const movies = filterContentByProfile(withFavoriteState(withProgressState(getAvailableMovies())));
    const availableMovies = filterContentByProfile(withFavoriteState(withProgressState(getAvailableMovies())));
    const continueWatching = withFavoriteState(getProgressContinueWatching(movies));
    const recentSeries = filterContentByProfile(getRecentlyAddedSeries(10));

    if (!movies.length && !recentSeries.length) {
        const profile = getActiveProfile();
        render("#content", `
            <section class="profile-library-empty">
                <h2>${isKidsProfile(profile) ? "Ainda não há conteúdo infantil" : "Biblioteca vazia"}</h2>
                <p>${isKidsProfile(profile) ? "Adicione filmes ou séries na área kids para que o perfil infantil possa assistir." : "Adicione vídeos à biblioteca para começar."}</p>
            </section>
        `);
        return;
    }

    renderMany("#content", [
        Carousel({ title: "Disponível no Computador", movies: availableMovies, variant: "wide" }),
        RecentSeriesSection(recentSeries),
        Carousel({ title: "Todos os Filmes", movies, variant: "poster" }),
        Carousel({ title: "Continue Assistindo", movies: continueWatching, variant: "wide" }),
        Carousel({ title: "Favoritos", movies: getFavoriteMovies(movies), id: "favorites", variant: "poster" })
    ]);
}

function ProfileEmptyHero() {
    const profile = getActiveProfile();
    const isKids = isKidsProfile(profile);

    return `
        <section class="hero profile-empty-hero">
            <div class="hero__content">
                <p class="profile-selector__eyebrow">${isKids ? "Perfil infantil" : "BRasa"}</p>
                <h1 class="hero__title">${isKids ? "Nenhum conteúdo infantil disponível" : "Sua biblioteca está pronta para começar"}</h1>
                <p class="hero__description">${isKids ? "Conteúdos marcados como kids aparecerão aqui." : "Adicione filmes ou séries locais para ver seus destaques aqui."}</p>
            </div>
        </section>
    `;
}

function RecentSeriesSection(series) {
    if (!series.length) return "";

    return `
        <section class="series-rail">
            <div class="carousel__header">
                <h2>Séries adicionadas recentemente</h2>
                <a href="pages/series.html">Ver todas</a>
            </div>
            <div class="series-rail__track">
                ${series.map(SeriesHomeCard).join("")}
            </div>
        </section>
    `;
}

function SeriesHomeCard(item) {
    const latestSeason = [...(item.seasons || [])].sort((a, b) => b.seasonNumber - a.seasonNumber)[0];
    const episodeLabel = item.episodeCount === 1 ? "1 episódio" : `${item.episodeCount} episódios`;
    const image = item.backdrop || item.poster || "";
    const seriesImage = seriesImageUrl(item, { type: "backdrop", size: "w780", fallback: image });

    return `
        <article class="series-home-card" data-series-id="${escapeAttribute(item.id)}" role="button" tabindex="0" aria-label="Abrir ${escapeAttribute(item.title)}">
            <div class="series-home-card__art">
                ${seriesImage ? `<img src="${escapeAttribute(seriesImage)}" alt="${escapeAttribute(item.title)}" loading="lazy"${tmdbImageFallbackAttributes(image)}>` : `<strong>${escapeHtml(item.title)}</strong>`}
                <span><i data-lucide="tv"></i>${episodeLabel}</span>
            </div>
            <div class="series-home-card__body">
                <h3>${escapeHtml(item.title)}</h3>
                <p>${latestSeason ? `Temporada ${latestSeason.seasonNumber}` : "Série local"}</p>
            </div>
        </article>
    `;
}

function bindMovieNavigation() {
    document.addEventListener("click", (event) => {
        const action = event.target.closest("[data-action]");

        if (action?.dataset.action === "favorite") {
            event.preventDefault();
            event.stopPropagation();
            const movie = getMovies().find((item) => String(item.id) === String(action.dataset.movieId));
            toggleFavorite(movie || action.dataset.movieId);
            renderCarousels();
            return;
        }

        const seriesTarget = event.target.closest("[data-series-id]");
        if (seriesTarget) {
            navigateTo(`pages/series.html?id=${seriesTarget.dataset.seriesId}`);
            return;
        }

        const target = event.target.closest("[data-movie-id]");
        if (target?.dataset.movieId) {
            navigateTo(`pages/movie.html?id=${target.dataset.movieId}`);
        }
    });

    document.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;

        const target = event.target.closest(".movie-card[data-movie-id], .series-home-card[data-series-id]");
        if (!target) return;

        event.preventDefault();
        navigateTo(target.dataset.seriesId
            ? `pages/series.html?id=${target.dataset.seriesId}`
            : `pages/movie.html?id=${target.dataset.movieId}`);
    });
}
