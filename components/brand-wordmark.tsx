/* eslint-disable @next/next/no-img-element -- Local assets are pre-sized. */
export function BrandWordmark({ className }: { className?: string }) {
	return (
		<span className={className}>
			<img src="/branding/wordmark.png" alt="Hliddal Lernprogramm" width={180} height={53} className="dark:hidden" />
			<img src="/branding/wordmark-dark.png" alt="Hliddal Lernprogramm" width={180} height={53} className="hidden dark:block" />
		</span>
	);
}
