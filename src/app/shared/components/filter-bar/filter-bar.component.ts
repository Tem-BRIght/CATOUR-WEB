import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';

@Component({
  selector: 'app-filter-bar',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './filter-bar.component.html',
  styleUrls: ['./filter-bar.component.scss']
})
export class FilterBarComponent {
  @Input() searchLabel = 'Search';
  @Input() searchPlaceholder = 'Search...';
  @Input() searchText = '';
  @Input() showStatusFilter = false;
  @Input() statusOptions: string[] = ['All'];
  @Input() selectedStatus = 'All';

  @Output() searchChange = new EventEmitter<string>();
  @Output() statusChange = new EventEmitter<string>();
  @Output() reset = new EventEmitter<void>();

  onSearchChange(value: string): void {
    this.searchChange.emit(value);
  }

  onStatusChange(value: string): void {
    this.statusChange.emit(value);
  }

  onReset(): void {
    this.reset.emit();
  }
}
