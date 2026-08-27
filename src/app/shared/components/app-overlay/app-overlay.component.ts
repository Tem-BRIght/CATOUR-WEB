import { AsyncPipe, NgIf } from '@angular/common';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { OverlayService } from '../../../services/overlay.service';

@Component({
  selector: 'app-overlay',
  standalone: true,
  imports: [AsyncPipe, NgIf],
  template: `
    <ng-container *ngIf="overlay.message$ | async as message">
      <div class="app-overlay-backdrop" (click)="overlay.dismiss()">
        <section
          class="app-overlay-panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby="app-overlay-title"
          (click)="$event.stopPropagation()">
          <button
            type="button"
            class="app-overlay-close"
            aria-label="Close"
            (click)="overlay.dismiss()">&times;</button>
          <h2 id="app-overlay-title">{{ message.title }}</h2>
          <p>{{ message.message }}</p>
          <button type="button" class="app-overlay-action" (click)="overlay.dismiss()">OK</button>
        </section>
      </div>
    </ng-container>
  `,
  styles: [`
    .app-overlay-backdrop {
      position: fixed;
      inset: 0;
      z-index: 10000;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1rem;
      background: rgba(15, 23, 42, 0.48);
      backdrop-filter: blur(3px);
    }

    .app-overlay-panel {
      position: relative;
      width: min(100%, 27rem);
      padding: 1.5rem;
      border: 1px solid var(--catour-border, #dde8f5);
      border-radius: 1rem;
      background: #fff;
      box-shadow: 0 1rem 3rem rgba(15, 23, 42, 0.25);
      animation: app-overlay-scale-in 180ms ease-out;
    }

    .app-overlay-panel h2 {
      margin: 0 2.5rem 0.75rem 0;
      color: var(--catour-navy, #0d2f6e);
      font-size: 1.15rem;
    }

    .app-overlay-panel p {
      margin: 0 0 1.25rem;
      color: var(--catour-text-muted, #5a6a7a);
      line-height: 1.55;
      white-space: pre-line;
    }

    .app-overlay-close {
      position: absolute;
      top: 0.75rem;
      right: 0.75rem;
      width: 2.75rem;
      height: 2.75rem;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: #5a6a7a;
      cursor: pointer;
      font-size: 1.5rem;
    }

    .app-overlay-action {
      width: 100%;
      min-height: 3rem;
      border: 0;
      border-radius: 0.55rem;
      background: var(--catour-brand-blue, #1aa7ff);
      color: #fff;
      cursor: pointer;
      font: inherit;
      font-weight: 700;
    }

    @media (min-width: 768px) {
      .app-overlay-panel { border-radius: 0.75rem; }
      .app-overlay-action { width: auto; min-width: 7rem; display: block; margin-left: auto; }
    }

    @keyframes app-overlay-scale-in {
      from { opacity: 0; transform: scale(0.96); }
      to { opacity: 1; transform: scale(1); }
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppOverlayComponent {
  constructor(readonly overlay: OverlayService) {}
}
