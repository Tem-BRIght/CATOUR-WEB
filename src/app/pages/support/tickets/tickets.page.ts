import { Component, HostListener, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AdminLayoutComponent } from '../../../shared/components/admin-layout/admin-layout.component';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../../services/auth.service';
import { SupportService } from '../../../services/support.service';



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
  isLoading = false;
  /** Ticket id whose "…" actions menu is currently open (null = none open). */
  openMenuId: string | null = null;
  menuCoords = { top: 0, left: 0 };
  private unsub: (() => void) | null = null;

  constructor(
    private support: SupportService,
    private authService: AuthService,
  ) {}

  ngOnInit() {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.unsub = this.support.listenTickets((data: any) => {
      if (!data) { this.tickets = []; return; }
      // data may be an object map or array; normalize to array
      if (Array.isArray(data)) this.tickets = data;
      else this.tickets = Object.values(data).sort((a: any, b: any) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    });
  }

  ngOnDestroy() { this.unsub?.(); }

  get adminId(): string { return this.authService.getUserId(); }

  createdAtDate(createdAt: any): Date | null {
    if (createdAt?.toDate) return createdAt.toDate();
    if (createdAt?.seconds != null) return new Date(createdAt.seconds * 1000);
    return null;
  }

  /**
   * The label a given admin sees for this ticket. Every admin looks at the
   * same ticket document, but the label depends on *who's looking*:
   *  - resolved tickets always read "Resolved"
   *  - the admin who claimed it sees "Assigned" (it's theirs to handle)
   *  - every other admin sees "In-Progress" (someone's on it, not them)
   *  - unclaimed tickets fall back to their raw status ("open"/"new")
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
      alert('Failed to update ticket status');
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
      alert('Failed to delete ticket');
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