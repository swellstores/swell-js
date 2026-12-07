/** What the answers allow, after the region's rule and GPC */
export interface ConsentEffective {
  analytics: boolean;
  marketing: boolean;
  sale_of_data: boolean;
}

/** A banner supplies at least one choice. Omitted purposes keep their answers. */
export type ConsentInput = Partial<ConsentEffective> &
  ({ analytics: boolean } | { marketing: boolean } | { sale_of_data: boolean });

export interface Consent {
  /** True when the choice is stored. False when capture is disabled. */
  saved: boolean;
  analytics: boolean | null;
  marketing: boolean | null;
  sale_of_data: boolean | null;
  gpc: boolean;
  rule: 'opt_in' | 'opt_out' | null;
  effective: ConsentEffective;
  /** false when the store records no ad attribution */
  capture?: false;
}
