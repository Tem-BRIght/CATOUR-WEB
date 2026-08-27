import { Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AdminLayoutComponent } from '../../../shared/components/admin-layout/admin-layout.component';
import { AuthService } from '../../../services/auth.service';
import { SupportService } from '../../../services/support.service';

@Component({
  selector: 'app-ticket-chat',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, AdminLayoutComponent],
  templateUrl: './ticket-chat.page.html',
  styleUrls: ['./ticket-chat.page.scss'],
})
export class TicketChatPage implements OnInit, OnDestroy {
  ticket: any = null;
  messages: any[] = [];
  draft = '';
  isSending = false;
  private ticketId = '';
  private unsubTicket: (() => void) | null = null;
  private unsubMessages: (() => void) | null = null;

  quickTemplates = [
    {
      label: '📋 Acknowledge',
      text: 'Dear Tourist,\n\nThank you for reaching out to CATOUR Support. We have received your message and our team is currently reviewing your inquiry. We will follow up with an update within 24 hours.\n\nBest regards,\nCATOUR Support Team',
    },
    {
      label: '💳 Payment Help',
      text: 'Dear Tourist,\n\nThank you for contacting us regarding your payment inquiry. We are currently verifying the transaction details with our payment provider to ensure your booking credentials are fully updated. We will notify you once verified.\n\nBest regards,\nCATOUR Support Team',
    },
    {
      label: '🗺️ Tour Booking',
      text: 'Dear Tourist,\n\nThank you for contacting CATOUR Support regarding your tour booking. We are reviewing your schedule and assigned tour details with our administration and will provide full confirmation shortly.\n\nBest regards,\nCATOUR Support Team',
    },
    {
      label: '🛠️ Tech Issue',
      text: 'Dear Tourist,\n\nThank you for reporting this issue. Our technical team has been notified and is currently investigating the error to ensure your app experience runs smoothly.\n\nBest regards,\nCATOUR Support Team',
    },
    {
      label: '✅ Resolved',
      text: 'Dear Tourist,\n\nWe would like to confirm that your inquiry has been resolved. If you have any further questions or need additional assistance during your tour, please feel free to reach out anytime.\n\nBest regards,\nCATOUR Support Team',
    },
  ];

  constructor(
    private route: ActivatedRoute,
    private support: SupportService,
    public authService: AuthService,
  ) {}

  ngOnInit(): void {
    this.ticketId = this.route.snapshot.paramMap.get('ticketId') || '';
    this.unsubTicket = this.support.listenTicket(this.ticketId, ticket => {
      this.ticket = ticket;
      if (ticket) {
        void this.support.markTicketRead(this.ticketId);
        void this.claimIfAvailable();
      }
    });
    this.unsubMessages = this.support.listenTicketMessages(this.ticketId, messages => {
      this.messages = messages;
    });
  }

  ngOnDestroy(): void {
    this.unsubTicket?.();
    this.unsubMessages?.();
  }

  get adminId(): string { return this.authService.getUserId(); }
  get readOnly(): boolean {
    return !!this.ticket?.assignedAdminId && this.ticket.assignedAdminId !== this.adminId;
  }

  applyTemplate(templateText: string): void {
    if (this.readOnly) return;
    this.draft = templateText;
  }

  categoryLabel(): string {
    return this.ticket?.category || 'General Inquiry';
  }

  categoryClass(): string {
    const c = (this.ticket?.category || '').toLowerCase();
    if (c.includes('payment')) return 'category-pill--payment';
    if (c.includes('safety')) return 'category-pill--safety';
    if (c.includes('booking') || c.includes('tour')) return 'category-pill--booking';
    if (c.includes('bug') || c.includes('tech')) return 'category-pill--tech';
    if (c.includes('feedback')) return 'category-pill--feedback';
    return 'category-pill--general';
  }

  priorityLabel(): string {
    return this.ticket?.priority || 'Low';
  }

  priorityClass(): string {
    const p = (this.ticket?.priority || 'low').toLowerCase();
    if (p === 'urgent') return 'priority-pill--urgent';
    if (p === 'high') return 'priority-pill--high';
    if (p === 'medium') return 'priority-pill--medium';
    return 'priority-pill--low';
  }

  async claimIfAvailable(): Promise<void> {
    if (!this.ticket || this.ticket.assignedAdminId || !this.adminId) return;
    try {
      await this.support.claimTicket(this.ticketId, this.adminId, this.authService.getEmail() || this.adminId);
    } catch (err) {
      console.error('Failed to claim support ticket', err);
    }
  }

  async send(): Promise<void> {
    const text = this.draft.trim();
    if (!text || this.readOnly || this.isSending) return;
    try {
      this.isSending = true;
      await this.claimIfAvailable();
      await this.support.sendTicketMessage(this.ticketId, this.adminId, text);
      this.draft = '';
    } catch (err) {
      console.error('Failed to send support message', err);
    } finally {
      this.isSending = false;
    }
  }

  messageDate(value: any): Date | null {
    if (value?.toDate) return value.toDate();
    if (value?.seconds != null) return new Date(value.seconds * 1000);
    return value ? new Date(value) : null;
  }
}
