#pragma once

#include "framework64/data_io.h"

// pl_mpeg.h references FILE in its public interface but does not include stdio.h itself
#include <stdio.h>
#include "framework64/desktop/pl_mpeg/pl_mpeg.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Tracks the read position of a data source that is being streamed into a pl_mpeg buffer. */
typedef struct {
    fw64DataSource* data_source;
    size_t position;
} fw64PlmDataSource;

/** Creates a pl_mpeg buffer which streams its data from the supplied data source.
 * The data source must support seeking and must remain valid for the lifetime of the buffer. */
plm_buffer_t* fw64_plm_buffer_create_with_data_source(fw64PlmDataSource* plm_data_source);

#ifdef __cplusplus
}
#endif
