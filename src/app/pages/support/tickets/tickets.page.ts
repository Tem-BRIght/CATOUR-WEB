import { Component, OnInit, OnDestroy } from '@angular/core';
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

  createdAtDate(createdAt: any): Date | null {
    if (createdAt?.toDate) return createdAt.toDate();
    if (createdAt?.seconds != null) return new Date(createdAt.seconds * 1000);
    return null;
  }

  async setStatus(ticket: any, status: string) {
    try {
      this.isLoading = true;
      await this.support.updateTicket(ticket.id, { status });
    } catch (err) {
      console.error('Failed to update ticket status', err);
      alert('Failed to update ticket status');
    } finally { this.isLoading = false; }
  }

  async deleteTicket(ticket: any) {
    if (!confirm('Delete this ticket?')) return;
    try {
      this.isLoading = true;
      await this.support.deleteTicket(ticket.id);
    } catch (err) {
      console.error('Failed to delete ticket', err);
      alert('Failed to delete ticket');
    } finally { this.isLoading = false; }
  }
}
