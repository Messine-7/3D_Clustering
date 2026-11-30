CREATE TABLE IF NOT EXISTS amazon.reviews_cleaned
(
    reviewerID      String,
    asin            String,
    summary         String,
    reviewText      String,
    ratio_helpfull  Nullable(Float32),
    overall         Float32,
    langue          String,
    overall_predict UInt8,
    unixReviewTime  DateTime,
    ingestedAt      DateTime,
    cat_neighborh   Int8 DEFAULT -1
)
ENGINE = MergeTree()
ORDER BY (asin, unixReviewTime)
SETTINGS index_granularity = 8192;
