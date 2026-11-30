// This file contains the implementation of pl_mpeg.
// It is compiled with warnings disabled as the vendored library is not warning clean for this project's settings.
// The data source callbacks live here because they require access to the internals of plm_buffer_t.

#define PL_MPEG_IMPLEMENTATION
#include "framework64/desktop/pl_mpeg/pl_mpeg_datasource.h"

// Mirrors plm_buffer_load_file_callback, reading from a fw64DataSource instead of a FILE*
static void fw64_plm_buffer_load_callback(plm_buffer_t* self, void* user) {
    fw64PlmDataSource* plm_data_source = (fw64PlmDataSource*)user;

    if (self->discard_read_bytes) {
        plm_buffer_discard_read_bytes(self);
    }

    size_t bytes_available = self->capacity - self->length;
    size_t bytes_read = fw64_data_source_read(plm_data_source->data_source, self->bytes + self->length, 1, bytes_available);
    self->length += bytes_read;
    plm_data_source->position += bytes_read;

    if (bytes_read == 0) {
        self->has_ended = TRUE;
    }
}

static void fw64_plm_buffer_seek_callback(plm_buffer_t* self, size_t offset, void* user) {
    PLM_UNUSED(self);
    fw64PlmDataSource* plm_data_source = (fw64PlmDataSource*)user;

    fw64_data_source_seek(plm_data_source->data_source, offset);
    plm_data_source->position = offset;
}

static size_t fw64_plm_buffer_tell_callback(plm_buffer_t* self, void* user) {
    PLM_UNUSED(self);
    fw64PlmDataSource* plm_data_source = (fw64PlmDataSource*)user;

    return plm_data_source->position;
}

plm_buffer_t* fw64_plm_buffer_create_with_data_source(fw64PlmDataSource* plm_data_source) {
    plm_data_source->position = 0;

    return plm_buffer_create_with_callbacks(
        fw64_plm_buffer_load_callback,
        fw64_plm_buffer_seek_callback,
        fw64_plm_buffer_tell_callback,
        fw64_data_source_size(plm_data_source->data_source),
        plm_data_source);
}
