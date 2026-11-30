CREATE DATABASE IF NOT EXISTS amazon;

CREATE TABLE IF NOT EXISTS amazon.reviews
(
    reviewerID     String,
    asin           String,
    reviewerName   String,
    helpful        Array(UInt32),
    reviewText     String,
    overall        Float32,
    summary        String,
    reviewTime     String,
    unixReviewTime DateTime
)
ENGINE = MergeTree()
ORDER BY (asin, unixReviewTime)
SETTINGS index_granularity = 8192;
