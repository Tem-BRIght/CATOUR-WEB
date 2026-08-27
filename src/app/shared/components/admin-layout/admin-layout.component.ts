import { CommonModule } from '@angular/common';
import { Component, HostListener, Input, OnDestroy, OnInit } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { SupportService } from '../../../services/support.service';

@Component({
  selector: 'app-admin-layout',
  standalone: true,
  imports: [CommonModule, RouterLink, RouterLinkActive],
  templateUrl: './admin-layout.component.html',
  styleUrls: ['./admin-layout.component.scss']
})
export class AdminLayoutComponent implements OnInit, OnDestroy {
  @Input() title = 'Admin';
  @Input() isSuperAdmin = false;

  sidebarOpen = false;
  unreadSupportCount = 0;
  private unsubscribeTickets: (() => void) | null = null;

  constructor(private supportService: SupportService) {}

  navItems = [
    { label: 'Dashboard', route: '/dashboard' },
    { label: 'Tourguide Schedules', route: '/tourguide' },
    { label: 'Feedback & Ratings', route: '/feedback-ratings' },
    { label: 'Monitor Real-Time Activity', route: '/monitoring' },
    { label: 'Number of Tourist / Tours', route: '/number-of-tourist' },
    { label: 'Destinations', route: '/destinations' },
    { label: 'Tour Types', route: '/tour-types' },
    { label: 'Users', route: '/users', section: 'Account Management' },
    { label: 'Tour Guides', route: '/tour-guides' },
    { label: 'Admins', route: '/admins', superOnly: true },
    { label: 'Support Tickets', route: '/support/tickets', section: 'Support' },
    { label: 'Problem Reports', route: '/support/reports' },
  ];

  get visibleNavItems() {
    return this.navItems.filter(item => !item.superOnly || this.isSuperAdmin);
  }

  ngOnInit(): void {
    this.unsubscribeTickets = this.supportService.listenTickets((data: any) => {
      const tickets = Array.isArray(data) ? data : Object.values(data || {});
      this.unreadSupportCount = tickets.filter((ticket: any) => ticket.unreadByAdmin === true).length;
    });
  }

  ngOnDestroy(): void {
    this.unsubscribeTickets?.();
  }

  toggleSidebar(): void { this.sidebarOpen = !this.sidebarOpen; }
  closeSidebar(): void { this.sidebarOpen = false; }
  onNavClick(): void { this.closeSidebar(); }

  @HostListener('window:resize')
  onResize(): void {
    if (window.innerWidth > 1024) this.sidebarOpen = false;
  }
}

