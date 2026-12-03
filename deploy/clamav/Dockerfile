FROM clamav/clamav:stable

RUN sed -i -E '/^[[:space:]#]*(StreamMaxLength|AlertExceedsMax|AlertEncrypted|ConcurrentDatabaseReload)[[:space:]]/d' /etc/clamav/clamd.conf \
    && printf '\nStreamMaxLength 10M\nAlertExceedsMax yes\nAlertEncrypted yes\nConcurrentDatabaseReload no\n' >> /etc/clamav/clamd.conf

EXPOSE 3310
