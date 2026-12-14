export interface GpuCard {
  id: string // stable: 'nv:<NVIDIA UUID>' or 'pnp:<Windows device id>'
  name: string
  vendor: 'nvidia' | 'amd' | 'intel' | 'other'
  memoryMb?: number
  cudaIndex?: number // nvidia-smi's index (PCI bus order, as CUDA with CUDA_DEVICE_ORDER=PCI_BUS_ID)
  uuid?: string // NVIDIA: GPU-xxxxxxxx-...
  pciBus?: string // NVIDIA: 00000000:01:00.0
  driver?: string // AMD: the Adrenalin version (AMD Software's own numbering, e.g. 26.2.2), from the driver's RadeonSoftwareVersion
}

export const cardMemoryText = (mb: number | undefined): string =>
  mb && mb > 0 ? (mb >= 1024 ? `${Math.round(mb / 1024)} GB` : `${Math.round(mb)} MB`) : ''
