import './style.css';
import { Game } from './core/Game';

// Let the loading screen paint before we spend a second generating the world.
requestAnimationFrame(() =>
  setTimeout(() => {
    try {
      const game = new Game(document.getElementById('app')!);
      (window as unknown as { game: Game }).game = game; // handy for debugging
      document.getElementById('loading')?.remove();
    } catch (e) {
      const el = document.getElementById('loading')!;
      el.innerHTML = `<h1>The sea is closed</h1><p>${(e as Error).message}</p><p>This needs a browser with WebGL2.</p>`;
      throw e;
    }
  }, 30),
);
