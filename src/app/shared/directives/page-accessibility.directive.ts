import { Directive, HostListener, ElementRef } from '@angular/core';

/**
 * This directive fixes accessibility warnings about aria-hidden and focused elements.
 * When a page is being hidden, it blurs any focused elements to prevent
 * "aria-hidden on focused element" warnings.
 * 
 * Usage: Add [appPageAccessibility] to any ion-content or app component that needs this fix.
 */
@Directive({
  selector: '[appPageAccessibility]',
  standalone: true
})
export class PageAccessibilityDirective {
  constructor(private el: ElementRef) {}

  @HostListener('ionViewWillLeave')
  onViewWillLeave(): void {
    // Blur any focused elements to prevent aria-hidden warnings
    const focused = this.el.nativeElement.querySelector(':focus') as HTMLElement;
    if (focused) {
      focused.blur();
      console.log('Blurred focused element on page leave:', focused.tagName);
    }
  }

  @HostListener('ionViewDidLeave')
  onViewDidLeave(): void {
    // Additional cleanup if needed
    const focused = document.activeElement as HTMLElement;
    if (focused && this.el.nativeElement.contains(focused)) {
      focused.blur();
    }
  }
}
