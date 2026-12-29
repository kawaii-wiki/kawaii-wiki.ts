import { useToast } from '@/composables/useToast'

/** Copies an address. Without clipboard access (plain HTTP, or refused) it is shown to copy by hand. */
export const useCopyUrl = () => {
  const toast = useToast()
  return async (url: string, copiedMessage: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url)
      toast.success(copiedMessage)
    } catch {
      toast.show(url, 'info', 15_000)
    }
  }
}
