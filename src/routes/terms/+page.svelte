<script lang="ts">
	import PageMeta from '#lib/components/PageMeta.svelte';
	import PublicPageHeader from '#lib/components/PublicPageHeader.svelte';
	import { resolve } from '$app/paths';
	import { publicPageStyles as styles } from '$panda/styles';
	import { cx } from 'styled-system/css';
	import { FileText, CheckCircle2, AlertTriangle, ShieldCheck, HardDrive } from '@lucide/svelte';

	let { data } = $props();
</script>

<PageMeta
	title="Terms of Service · Scraps Cache"
	description="Terms of service and acceptable use guidelines for Scraps Cache."
/>

<div class={styles.root}>
	<PublicPageHeader />

	<main class={styles.wideMain}>
		<div class={styles.intro}>
			<div class={styles.termsBadge}>
				<FileText class={styles.badgeIcon} aria-hidden="true" />
				Legal & Usage
			</div>
			<h1 class={styles.pageTitle}>Terms of Service</h1>
			<p class={styles.updated}>Last updated: January 2027</p>
		</div>

		<div class={styles.sections}>
			<section class={styles.section}>
				<h2 class={styles.sectionHeading}>
					<CheckCircle2 class={styles.sectionIcon} aria-hidden="true" />
					1. Agreement to Terms
				</h2>
				<p class={styles.sectionCopy}>
					By accessing or using Scraps Cache (the "Service"), you agree to be bound by these Terms
					of Service. If you do not agree to these terms, do not use the Service.
				</p>
			</section>

			<section class={styles.section}>
				<h2 class={styles.sectionHeading}>
					<ShieldCheck class={styles.sectionIcon} aria-hidden="true" />
					2. Software License & Open Source
				</h2>
				<p class={styles.sectionCopy}>
					The Scraps Cache client application is open-source software licensed under the MIT
					License. You are free to inspect, fork, modify, redistribute, or self-host your own
					instances according to the terms of the MIT License.
				</p>
			</section>

			<section class={styles.section}>
				<h2 class={styles.sectionHeading}>
					<AlertTriangle class={cx(styles.sectionIcon, styles.warningIcon)} aria-hidden="true" />
					3. Acceptable Use of Hosted Sync Relay
				</h2>
				<p class={styles.sectionCopy}>
					When utilizing any public or hosted sync relay provided by Scraps Cache:
				</p>
				<ul class={styles.sectionList}>
					<li>You agree not to upload malicious software, malware, or exploit scripts.</li>
					<li>
						You agree not to launch denial-of-service (DoS) attacks or intentionally circumvent
						storage quotas or rate limits.
					</li>
					<li>
						You agree not to use the sync relay for distributing unlawful, harmful, or
						copyright-infringing content.
					</li>
				</ul>
				<p class={styles.sectionCopy}>
					We reserve the right to limit or suspend sync access for clients that abuse network
					resources or disrupt services for other users.
				</p>
			</section>

			<section class={styles.section}>
				<h2 class={styles.sectionHeading}>
					4. Backup Passphrase, Keys & Zero-Knowledge Architecture
				</h2>
				<p class={styles.sectionCopy}>
					Scraps Cache operates on a strict zero-knowledge, client-side encryption architecture. No
					unencrypted notes, titles, drawings, or photos are ever exposed to or stored by the
					server:
				</p>
				<ul class={styles.sectionList}>
					<li>
						<strong>Backup Passphrase:</strong> The only password or passphrase you ever create is for
						encrypting offline backup files. If you encrypt a backup file with a passphrase, you are solely
						responsible for remembering it. We do not have access to your passphrase and cannot recover
						it or decrypt your backup if you forget it.
					</li>
					<li>
						<strong>Sync Keys & Pairing Codes:</strong> When using multi-device sync, cryptographic sync
						keys are generated automatically on your device and stored in local device storage. Linking
						devices uses temporary one-time pairing codes over encrypted channels. We never have access
						to your unencrypted keys.
					</li>
					<li>
						<strong>Zero Content Exposure:</strong> All content is encrypted on your hardware before transmission
						using an authenticated cipher (XChaCha20-Poly1305). The hosted relay only sees opaque ciphertext
						blobs and anonymous identifiers.
					</li>
				</ul>
			</section>

			<section class={styles.section}>
				<h2 class={styles.sectionHeading}>5. Disclaimer of Warranties</h2>
				<p class={styles.sectionCopy}>
					THE SOFTWARE AND HOSTED SERVICES ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
					EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
					FITNESS FOR A PARTICULAR PURPOSE, AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
					COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES, OR OTHER LIABILITY.
				</p>
			</section>

			<section class={styles.section}>
				<h2 class={styles.sectionHeading}>6. Service Modifications & Advance Notice</h2>
				<p class={styles.sectionCopy}>
					If we ever decide to permanently discontinue the hosted sync relay or permanently delete
					hosted data, we will provide advance notice (via in-app notification or project channels)
					so you have ample time to export or back up your notes.
				</p>
				<p class={styles.sectionCopy}>
					Because Scraps Cache is offline-first, all notes stored locally on your device will
					continue to work normally and remain completely accessible to you regardless of hosted
					service availability.
				</p>
			</section>

			<section class={styles.section}>
				<h2 class={styles.sectionHeading}>
					<HardDrive class={styles.sectionIcon} aria-hidden="true" />
					7. Paid Storage Plans
				</h2>
				<p class={styles.sectionCopy}>
					Scraps Cache and all of its features are free. Every synced workspace comes with an
					allowance of encrypted cloud storage. Where the hosted service offers storage plans, a
					plan raises that allowance for the workspaces you put under it, up to the number the app
					shows. A plan changes nothing else.
				</p>
				<ul class={styles.sectionList}>
					<li>
						<strong>Billing:</strong> A plan is a subscription paid in advance, by the month or by the
						year. The price, with any tax included in it, is shown before you buy. The subscription renews
						automatically for the same period at the price then in force until you cancel it.
					</li>
					<li>
						<strong>Where you buy:</strong> In the iPhone app a plan is bought from Apple through your
						Apple Account, and Apple's terms apply to the payment. On the web it is bought on the checkout
						page of our payment provider, which names the seller and sends your receipts.
					</li>
					{#if data.seller.length}
						<li>
							<strong>Who provides the service:</strong>
							{data.seller.join(', ')}. Contact:
							<a href="mailto:support@scrapscache.com" class={styles.inlineLink}>
								support@scrapscache.com
							</a>.
						</li>
					{/if}
					<li>
						<strong>Cancelling:</strong> You can cancel at any time: in your Apple Account settings under
						Subscriptions for a plan bought in the iPhone app, or from Sync › Storage plan in the web
						app for a plan bought on the web. The plan then stays in place until the end of the period
						already paid for and does not renew.
					</li>
					<li>
						<strong>Starting at once:</strong> A plan's storage is yours from the moment the payment is
						confirmed. By buying you ask for the service to begin straight away, within the time in which
						you may still withdraw.
					</li>
					<li>
						<strong>Withdrawal:</strong> If you bought a plan on the web, you may withdraw from the
						purchase within 14 days of it without giving a reason. Open Sync › Storage plan in the
						web app and choose "Withdraw from the contract here", or send any clear statement to
						<a href="mailto:support@scrapscache.com" class={styles.inlineLink}>
							support@scrapscache.com
						</a>, for example: "I withdraw from my contract for the storage plan bought on [date]",
						with the email address you paid with. Your statement is in time if you send it before
						the 14 days are over. We confirm that we received it, the plan ends, and everything you
						paid is refunded without delay, at the latest within 14 days, to the means of payment
						you used and at no cost to you. We do not charge for the days the plan was in use. A
						plan bought in the iPhone app is sold by Apple: withdrawal and refunds for it are
						decided and paid by Apple, at reportaproblem.apple.com.
					</li>
					<li>
						<strong>Other refunds:</strong> Apart from withdrawal, and from what the law requires, payments
						for a period that has begun are not refunded.
					</li>
					<li>
						<strong>Complaints:</strong> If something about a plan is not as it should be, write to
						<a href="mailto:support@scrapscache.com" class={styles.inlineLink}>
							support@scrapscache.com
						</a>. We answer within 30 days. If you are a consumer and we cannot settle it, you may
						turn to an alternative dispute resolution body or the consumer authority of your
						country. Nothing in these terms limits the rights the consumer law of your country gives
						you.
					</li>
					<li>
						<strong>When a plan ends:</strong> If a renewal payment fails, the plan's storage stays for
						a few more days while the payment is tried again. After a plan has ended, or has been refunded,
						the workspaces it covered return to the free allowance. Nothing is deleted from your devices.
						A workspace that holds more than the free allowance keeps its cloud copy, but the service
						stops accepting new changes for it until it fits again or a plan covers it; older versions
						kept for note history may be removed to make room.
					</li>
					<li>
						<strong>Changes:</strong> If the price or the size of a plan changes, you are told ahead of
						your next renewal, and the change applies from that renewal at the earliest. If the hosted
						service is discontinued, the unused part of a period already paid for is refunded.
					</li>
				</ul>
			</section>
		</div>

		<footer class={styles.footer}>
			<p>© Scraps Cache. MIT Licensed.</p>
			<div class={styles.footerLinks}>
				<a href={resolve('privacy')} class={styles.footerLink}>Privacy Policy</a>

				<a href={resolve('')} class={styles.footerLink}>Home</a>
			</div>
		</footer>
	</main>
</div>
