export interface PublicCompany {
  id: string
  name: string
  industry: string | null
  address: string | null
  ustp_coverage: string | null
  remaining_slots: number
}

export interface PublicDirectory {
  academic_year: string
  semester: string
  items: PublicCompany[]
  next_offset: number | null
}
