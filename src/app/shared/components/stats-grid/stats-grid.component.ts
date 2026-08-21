import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';

export interface StatItem {
  label: string;
  value: string | number;
  change?: string;
  positive?: boolean;
  subtext?: string;
}

@Component({
  selector: 'app-stats-grid',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './stats-grid.component.html',
  styleUrls: ['./stats-grid.component.scss']
})
export class StatsGridComponent {
  @Input() stats: StatItem[] = [];
}
