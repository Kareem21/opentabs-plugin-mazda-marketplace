export interface RawListing {
  id?: string;
  marketplace_listing_title?: string;
  listing_price?: { formatted_amount?: string; amount?: string };
  location?: { reverse_geocode?: { city?: string; state?: string } };
  marketplace_listing_seller?: { name?: string };
  primary_listing_photo?: { image?: { uri?: string } };
  is_sold?: boolean;
}

export const mapListing = (l: RawListing) => {
  const geo = l.location?.reverse_geocode;
  return {
    id: l.id ?? '',
    title: l.marketplace_listing_title ?? '',
    price: l.listing_price?.formatted_amount ?? '',
    price_amount: l.listing_price?.amount ?? '',
    location: [geo?.city, geo?.state].filter(Boolean).join(', '),
    seller_name: l.marketplace_listing_seller?.name ?? '',
    image_url: l.primary_listing_photo?.image?.uri ?? '',
    is_sold: l.is_sold ?? false,
  };
};

export type Listing = ReturnType<typeof mapListing>;
