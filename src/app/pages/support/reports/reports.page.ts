import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AdminLayoutComponent } from '../../../shared/components/admin-layout/admin-layout.component';
import { AuthService } from '../../../services/auth.service';
import { SupportService } from '../../../services/support.service';

@Component({
  selector: 'app-support-reports',
  templateUrl: './reports.page.html',
  styleUrls: ['./reports.page.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule, AdminLayoutComponent]
})
export class SupportReportsPage implements OnInit, OnDestroy {
  isSuperAdmin = false;
  reports: any[] = [];
  isLoading = false;
  private unsub: (() => void) | null = null;

  constructor(
    private support: SupportService,
    private authService: AuthService,
  ) {}

  ngOnInit() {
    this.isSuperAdmin = this.authService.isSuperAdmin();
    this.unsub = this.support.listenReports((data: any) => {
      if (!data) { this.reports = []; return; }
      if (Array.isArray(data)) this.reports = data;
      else this.reports = Object.values(data).sort((a: any, b: any) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    });
  }

  ngOnDestroy() { this.unsub?.(); }

  createdAtDate(createdAt: any): Date | null {
    if (createdAt?.toDate) return createdAt.toDate();
    if (createdAt?.seconds != null) return new Date(createdAt.seconds * 1000);
    return null;
  }

  async setStatus(r: any, status: string) {
    try { this.isLoading = true; await this.support.updateReport(r.id, { status }); }
    catch (err) { console.error(err); alert('Failed to update report'); }
    finally { this.isLoading = false; }
  }

  async deleteReport(r: any) {
    if (!confirm('Delete this report?')) return;
    try { this.isLoading = true; await this.support.deleteReport(r.id); }
    catch (err) { console.error(err); alert('Failed to delete report'); }
    finally { this.isLoading = false; }
  }
}
