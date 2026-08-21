import { CommonModule } from '@angular/common';
import { Component, HostListener, Input } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

@Component({
  selector: 'app-admin-layout',
  standalone: true,
  imports: [CommonModule, RouterLink, RouterLinkActive],
  templateUrl: './admin-layout.component.html',
  styleUrls: ['./admin-layout.component.scss']
})
export class AdminLayoutComponent {
  @Input() title = 'Admin';
  @Input() isSuperAdmin = false;

  sidebarOpen = false;

  navItems = [
    { label: 'Dashboard', route: '/dashboard' },
    { label: 'TOURGUIDE SCHEDULES', route: '/tourguide' },
    { label: 'Feedback & Ratings', route: '/feedback-ratings' },
    { label: 'Monitor Real-Time Activity', route: '/monitoring' },
    { label: 'Number of Tourist / Tours', route: '/number-of-tourist' },
    { label: 'Destinations', route: '/destinations' },
    { label: 'Users', route: '/users', section: 'Account Management' },
    { label: 'Tour Guides', route: '/tour-guides' },
    { label: 'Admins', route: '/admins', superOnly: true },
    { label: 'Support Tickets', route: '/support/tickets', section: 'Support' },
    { label: 'Problem Reports', route: '/support/reports' },
  ];

  get visibleNavItems() {
    return this.navItems.filter(item => !item.superOnly || this.isSuperAdmin);
  }

  toggleSidebar(): void { this.sidebarOpen = !this.sidebarOpen; }
  closeSidebar(): void { this.sidebarOpen = false; }
  onNavClick(): void { this.closeSidebar(); }

  @HostListener('window:resize')
  onResize(): void {
    if (window.innerWidth > 1024) this.sidebarOpen = false;
  }
}

