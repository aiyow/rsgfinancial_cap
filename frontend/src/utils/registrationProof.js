const images = '.jpg,.jpeg,.jfif,.png'
const documents = images + ',.pdf,.docx'
const maxBytes = 5 * 1024 * 1024

export function registrationProofExtensions(type) {
  return type === 'DOCUMENT' ? documents : images
}

export function registrationProofError(file, type) {
  if (!file?.size) return 'Choose one proof file.'
  if (file.size > maxBytes) return 'The proof file must be 5 MiB or smaller.'
  const extension = file.name.match(/\.[^.]+$/)?.[0].toLowerCase()
  if (!registrationProofExtensions(type).split(',').includes(extension)) return 'Choose a file in one of the accepted formats.'
  return ''
}
