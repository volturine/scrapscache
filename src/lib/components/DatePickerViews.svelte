<script lang="ts">
	import { datePickerGridBtn as gridBtn, datePickerStyles as styles } from '$panda/styles';
	import { DatePicker, useDatePickerContext } from '@ark-ui/svelte/date-picker';
	import { ChevronLeft, ChevronRight } from '@lucide/svelte';
	import type { DateValue } from '@internationalized/date';
	import { untrack, type Snippet } from 'svelte';
	import { appClock } from '#lib/appClock.svelte.js';
	import { dayKey } from '#lib/utils.js';
	import { iconButton } from 'styled-system/recipes';

	let {
		at,
		dayExtra,
		dayNote,
		onDayClick,
		onDayPointerDown,
		onDayPointerUp,
		onDayPointerLeave,
		onDayPointerCancel,
		onDayContextMenu
	}: {
		/** A day to bring up the month of, each time it is set anew. */
		at?: DateValue;
		dayExtra?: Snippet<[DateValue]>;
		/** Words joined to a day's accessible name, for what a visual mark on it means. */
		dayNote?: (day: DateValue) => string | undefined;
		/** A day picked, with the pointer or with Enter or Space. */
		onDayClick: (day: DateValue, e: MouseEvent | KeyboardEvent) => void;
		onDayPointerDown?: (day: DateValue, e: PointerEvent) => void;
		onDayPointerUp?: (day: DateValue, e: PointerEvent) => void;
		onDayPointerLeave?: (day: DateValue, e: PointerEvent) => void;
		onDayPointerCancel?: (day: DateValue, e: PointerEvent) => void;
		onDayContextMenu?: (day: DateValue, e: MouseEvent) => void;
	} = $props();

	/** The date picker looks at the clock only when it draws a day, so past midnight it is late. */
	const today = $derived(dayKey(appClock.now));

	// Asked of the date picker, not passed as its `focusedValue`: after an arrow key it answers
	// a changed prop by focusing the day, which takes the caret from a time being typed.
	const picker = useDatePickerContext();
	$effect(() => {
		const day = at;
		if (day) untrack(() => picker().setFocusedValue(day));
	});

	const navBtn = iconButton({ variant: 'ghost', size: 'compact' });
</script>

<!-- Without Content the date picker finds no day to move focus to on the arrow keys. -->
<DatePicker.Content class={styles.panel}>
	<DatePicker.View view="day">
		<DatePicker.Context>
			{#snippet render(datePicker)}
				<DatePicker.ViewControl class={styles.viewControl}>
					<DatePicker.PrevTrigger class={navBtn} aria-label="Previous month">
						<ChevronLeft size={16} />
					</DatePicker.PrevTrigger>
					<DatePicker.ViewTrigger class={styles.viewButton}>
						<DatePicker.RangeText />
					</DatePicker.ViewTrigger>
					<DatePicker.NextTrigger class={navBtn} aria-label="Next month">
						<ChevronRight size={16} />
					</DatePicker.NextTrigger>
				</DatePicker.ViewControl>
				<DatePicker.Table class={['calendar-table', styles.table]}>
					<DatePicker.TableHead>
						<DatePicker.TableRow class={styles.weekHeader}>
							{#each datePicker().weekDays as weekDay (weekDay.value.toString())}
								<DatePicker.TableHeader>{weekDay.narrow}</DatePicker.TableHeader>
							{/each}
						</DatePicker.TableRow>
					</DatePicker.TableHead>
					<DatePicker.TableBody>
						{#each datePicker().weeks as week (week[0].toString())}
							<DatePicker.TableRow class={styles.weekRow}>
								{#each week as day (day.toString())}
									<DatePicker.TableCell value={day} class={styles.dayCell}>
										<DatePicker.TableCellTrigger>
											{#snippet asChild(triggerProps)}
												{@const { onClick, onclick, ...safeProps } = triggerProps() as Record<
													string,
													any
												>}
												{@const note = dayNote?.(day)}
												<button
													type="button"
													{...safeProps}
													aria-label={note
														? `${safeProps['aria-label']}, ${note}`
														: safeProps['aria-label']}
													data-today={day.toString() === today ? '' : undefined}
													class={gridBtn.day}
													onpointerdown={(e) => onDayPointerDown?.(day, e)}
													onpointerup={(e) => onDayPointerUp?.(day, e)}
													onpointerleave={(e) => onDayPointerLeave?.(day, e)}
													onpointercancel={(e) => onDayPointerCancel?.(day, e)}
													oncontextmenu={(e) => {
														e.preventDefault();
														onDayContextMenu?.(day, e);
													}}
													onclick={(e) => {
														e.preventDefault();
														onDayClick(day, e);
													}}
													onkeydown={(e) => {
														// Prevented, the table leaves the key alone and the button does not
														// click as well.
														if (e.key !== 'Enter' && e.key !== ' ') return;
														e.preventDefault();
														onDayClick(day, e);
													}}
												>
													{day.day}
													{@render dayExtra?.(day)}
												</button>
											{/snippet}
										</DatePicker.TableCellTrigger>
									</DatePicker.TableCell>
								{/each}
							</DatePicker.TableRow>
						{/each}
					</DatePicker.TableBody>
				</DatePicker.Table>
			{/snippet}
		</DatePicker.Context>
	</DatePicker.View>

	<DatePicker.View view="month">
		<DatePicker.Context>
			{#snippet render(datePicker)}
				<DatePicker.ViewControl class={styles.viewControl}>
					<DatePicker.PrevTrigger class={navBtn} aria-label="Previous month">
						<ChevronLeft size={16} />
					</DatePicker.PrevTrigger>
					<DatePicker.ViewTrigger class={styles.viewButton}>
						<DatePicker.RangeText />
					</DatePicker.ViewTrigger>
					<DatePicker.NextTrigger class={navBtn} aria-label="Next year">
						<ChevronRight size={16} />
					</DatePicker.NextTrigger>
				</DatePicker.ViewControl>
				<DatePicker.Table class={['calendar-table', 'calendar-table-fill', styles.table]}>
					<DatePicker.TableBody>
						{#each datePicker().getMonthsGrid({ columns: 4, format: 'short' }) as months, row (row)}
							<DatePicker.TableRow>
								{#each months as month (month.value)}
									<DatePicker.TableCell value={month.value}>
										<DatePicker.TableCellTrigger class={gridBtn.month}>
											{month.label}
										</DatePicker.TableCellTrigger>
									</DatePicker.TableCell>
								{/each}
							</DatePicker.TableRow>
						{/each}
					</DatePicker.TableBody>
				</DatePicker.Table>
			{/snippet}
		</DatePicker.Context>
	</DatePicker.View>

	<DatePicker.View view="year">
		<DatePicker.Context>
			{#snippet render(datePicker)}
				<DatePicker.ViewControl class={styles.viewControl}>
					<DatePicker.PrevTrigger class={navBtn} aria-label="Previous decade">
						<ChevronLeft size={16} />
					</DatePicker.PrevTrigger>
					<DatePicker.ViewTrigger class={styles.viewButton}>
						<DatePicker.RangeText />
					</DatePicker.ViewTrigger>
					<DatePicker.NextTrigger class={navBtn} aria-label="Next decade">
						<ChevronRight size={16} />
					</DatePicker.NextTrigger>
				</DatePicker.ViewControl>
				<DatePicker.Table class={['calendar-table', 'calendar-table-fill', styles.table]}>
					<DatePicker.TableBody>
						{#each datePicker().getYearsGrid({ columns: 4 }) as years, row (row)}
							<DatePicker.TableRow>
								{#each years as year (year.value)}
									<DatePicker.TableCell value={year.value}>
										<DatePicker.TableCellTrigger class={gridBtn.month}>
											{year.label}
										</DatePicker.TableCellTrigger>
									</DatePicker.TableCell>
								{/each}
							</DatePicker.TableRow>
						{/each}
					</DatePicker.TableBody>
				</DatePicker.Table>
			{/snippet}
		</DatePicker.Context>
	</DatePicker.View>
</DatePicker.Content>
