'use strict';
// Reply texts used by the sandbox sending engine. Kept separate from the evaluation dataset
// (tests/eval) so that the classifier is never evaluated on the texts the simulator produces.
const CORPUS = {
  interested: [
    'Hi, thanks for the note {first} here. This is relevant for us right now. Could we do a quick call this week?',
    'Thanks for reaching out. Yes, I would like to hear more about how this works for a team our size. When are you free?',
    'Good timing. We have been discussing exactly this. Send me a couple of times for a 15 minute chat.',
    'Interested. Can you share pricing and how long setup usually takes?',
    'Happy to take a call. Next Tuesday or Wednesday afternoon would suit me.',
  ],
  not_interested: [
    'Thanks, but we are not interested at the moment.',
    'We already have a solution for this and are happy with it. No thank you.',
    'Not a priority for {company} this year, sorry.',
    'No thanks, we do this in-house.',
  ],
  unsubscribe: [
    'Please remove me from your mailing list.',
    'Not interested. Please do not contact me again.',
    'Unsubscribe me please.',
  ],
  complaint: ['This is spam. Stop emailing me or I will report you.'],
  ooo: [
    'Thank you for your email. I am out of the office until Monday with limited access to email.',
    'Automatic reply: I am on annual leave and will reply when I am back next week.',
    'I am travelling for work this week and will respond when I return.',
  ],
  follow_up_required: [
    'Not right now. Can you reach out again next quarter?',
    'I am not the right person for this. Please speak to our operations lead instead.',
    'Who are you and how did you get my email address?',
    'We are mid-way through a restructure. Try me again in a couple of months.',
  ],
  spam: [
    'Thank you for contacting us. Your ticket #{n} has been created and an agent will reply soon.',
    'Boost your sales with our SEO agency! Free audit this week only, reply YES.',
  ],
};

module.exports = { CORPUS };
