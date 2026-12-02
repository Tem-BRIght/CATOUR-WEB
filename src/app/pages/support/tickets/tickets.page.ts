import { Component, HostListener, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AdminLayoutComponent } from '../../../shared/components/admin-layout/admin-layout.component';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../../services/auth.service';
import { SupportService } from '../../../services/support.service';
import { OverlayService } from '../../../services/overlay.service';



@Component({
  selector: 'app-support-tickets',
  templateUrl: './tickets.page.html',
  styleUrls: ['./tickets.page.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, AdminLayoutComponent]
})
export class SupportTicketsPage implements OnInit, OnDestroy {
  isSuperAdmin = false;
  tickets: any[] = [];
  isLoading = true;
  hasLoaded = false;
  selectedFilter: 'all' | 'open' | 'assigned' | 'resolved' = 'all';
  selectedCategory = 'all';
  searchQuery = '';

  /** Ticket id whose "…" actions menu is currently open (null = none open). */
  openMenuId: string | null = null;
  menuCoords = { top: 0, left: 0 };
  private unsub: (() => void) | null = null;

  constructor(
    private support: SupportService,
    private authService: AuthService,
    private overlay: OverlayService,
  ) {}

  ngOnInit() {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.unsub = this.support.listenTickets((data: any) => {
      if (!data) {
        this.tickets = [];
        this.hasLoaded = true;
        this.isLoading = false;
        return;
      }
      // data may be an object map or array; normalize to array
      if (Array.isArray(data)) this.tickets = data;
      else this.tickets = Object.values(data).sort((a: any, b: any) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
      this.hasLoaded = true;
      this.isLoading = false;
    });
  }

  ngOnDestroy() { this.unsub?.(); }

  get adminId(): string { return this.authService.getUserId(); }

  get filteredTickets(): any[] {
    return this.tickets.filter(t => {
      // Filter by status tab
      if (this.selectedFilter === 'open' && (t.status === 'resolved' || !!t.assignedAdminId)) return false;
      if (this.selectedFilter === 'assigned' && (!t.assignedAdminId || t.status === 'resolved')) return false;
      if (this.selectedFilter === 'resolved' && t.status !== 'resolved') return false;

      // Filter by category
      if (this.selectedCategory !== 'all' && (t.category || 'General Inquiry') !== this.selectedCategory) return false;

      // Filter by search query
      if (this.searchQuery.trim()) {
        const q = this.searchQuery.toLowerCase();
        const name = (t.userName || '').toLowerCase();
        const email = (t.userEmail || t.email || '').toLowerCase();
        const msg = (t.message || t.details || t.subject || '').toLowerCase();
        const cat = (t.category || '').toLowerCase();
        return name.includes(q) || email.includes(q) || msg.includes(q) || cat.includes(q);
      }

      return true;
    });
  }

  createdAtDate(createdAt: any): Date | null {
    if (createdAt?.toDate) return createdAt.toDate();
    if (createdAt?.seconds != null) return new Date(createdAt.seconds * 1000);
    return null;
  }

  /**
   * The label a given admin sees for this ticket.
   */
  statusLabel(ticket: any): string {
    if (ticket.status === 'resolved') return 'Resolved';
    if (!ticket.assignedAdminId) return ticket.status || 'Open';
    return ticket.assignedAdminId === this.adminId ? 'Assigned' : 'In-Progress';
  }

  statusClass(ticket: any): string {
    const label = this.statusLabel(ticket).toLowerCase();
    if (label === 'resolved') return 'status-pill--resolved';
    if (label === 'assigned') return 'status-pill--assigned';
    if (label === 'in-progress') return 'status-pill--in-progress';
    return 'status-pill--open';
  }

  priorityLabel(ticket: any): string {
    return ticket.priority || 'Low';
  }

  priorityClass(ticket: any): string {
    const p = (ticket.priority || 'low').toLowerCase();
    if (p === 'urgent') return 'priority-pill--urgent';
    if (p === 'high') return 'priority-pill--high';
    if (p === 'medium') return 'priority-pill--medium';
    return 'priority-pill--low';
  }

  categoryLabel(ticket: any): string {
    return ticket.category || 'General';
  }

  categoryClass(ticket: any): string {
    const c = (ticket.category || '').toLowerCase();
    if (c.includes('payment')) return 'category-pill--payment';
    if (c.includes('safety')) return 'category-pill--safety';
    if (c.includes('booking') || c.includes('tour')) return 'category-pill--booking';
    if (c.includes('bug') || c.includes('tech')) return 'category-pill--tech';
    if (c.includes('feedback')) return 'category-pill--feedback';
    return 'category-pill--general';
  }

  closeMenu() { this.openMenuId = null; }

  // Clicking anywhere outside an open menu closes it.
  @HostListener('document:click')
  onDocumentClick() { this.closeMenu(); }

  async setStatus(ticket: any, status: string) {
    this.closeMenu();
    try {
      this.isLoading = true;
      await this.support.updateTicket(ticket.id, { status });
    } catch (err) {
      console.error('Failed to update ticket status', err);
      this.overlay.show('Failed to update ticket status', 'Error');
    } finally { this.isLoading = false; }
  }

  async deleteTicket(ticket: any) {
    this.closeMenu();
    if (!confirm('Delete this ticket?')) return;
    try {
      this.isLoading = true;
      await this.support.deleteTicket(ticket.id);
    } catch (err) {
      console.error('Failed to delete ticket', err);
      this.overlay.show('Failed to delete ticket', 'Error');
    } finally { this.isLoading = false; }
  }
  toggleMenu(ticketId: string, event: MouseEvent) {
    event.stopPropagation();

    if (this.openMenuId === ticketId) {
      this.closeMenu();
      return;
    }

    this.openMenuId = ticketId;
    const trigger = event.currentTarget as HTMLElement;
    const rect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const menuHeight = 125;
    const menuWidth = 150;

    let targetTop = rect.bottom + 4;
    let targetLeft = rect.right - menuWidth;

    if (rect.bottom + menuHeight > viewportHeight) {
      targetTop = rect.top - menuHeight - 4;
    }

    targetTop = Math.max(4, Math.min(targetTop, viewportHeight - menuHeight - 4));
    targetLeft = Math.max(4, Math.min(targetLeft, window.innerWidth - menuWidth - 4));

    this.menuCoords = { top: targetTop, left: targetLeft };
  }

  
}